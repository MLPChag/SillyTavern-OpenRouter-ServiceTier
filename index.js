/**
 * OpenRouter Service Tier
 *
 * Routes OpenRouter (Chat Completion) requests to the Flex, Priority or Ultrafast endpoint of the
 * selected model, when that model offers it. SillyTavern does not send `service_tier` for OpenRouter,
 * so the tier endpoints are put at the front of the provider order instead (e.g. `openai/flex`),
 * which OpenRouter accepts: https://openrouter.ai/docs/guides/features/service-tiers
 */

const MODULE_NAME = 'openrouterServiceTier';
const LOG_PREFIX = '[OpenRouter Service Tier]';
const CACHE_TTL_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 5000;

const TIERS = Object.freeze({
    flex: 'Flex',
    priority: 'Priority',
    ultrafast: 'Ultrafast',
});

const DEFAULT_SETTINGS = Object.freeze({
    tier: '',
    fallback: true,
});

/**
 * @typedef {object} OpenRouterEndpoint
 * @property {string} provider_name Display name, e.g. "OpenAI"
 * @property {string} tag Endpoint slug usable in provider.order, e.g. "openai/flex"
 * @property {string|null} service_tier "flex", "priority", "ultrafast", or null for standard
 */

/**
 * Last successful lookup per model. Kept after it expires, as a fallback when a refresh fails.
 * @type {Map<string, {at: number, endpoints: OpenRouterEndpoint[]}>}
 */
const endpointCache = new Map();
/** @type {Map<string, Promise<OpenRouterEndpoint[]|null>>} */
const pendingLookups = new Map();
let statusRequestId = 0;

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    if (!extensionSettings[MODULE_NAME] || typeof extensionSettings[MODULE_NAME] !== 'object') {
        extensionSettings[MODULE_NAME] = {};
    }
    const settings = extensionSettings[MODULE_NAME];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (settings[key] === undefined) {
            settings[key] = value;
        }
    }
    if (settings.tier && !Object.hasOwn(TIERS, settings.tier)) {
        settings.tier = '';
    }
    return settings;
}

/**
 * Fetches the endpoints of an OpenRouter model from its public API.
 * @param {string} model OpenRouter model ID
 * @returns {Promise<OpenRouterEndpoint[]|null>} Endpoints, or null if the lookup failed or timed out
 */
async function fetchModelEndpoints(model) {
    try {
        const response = await fetch(`https://openrouter.ai/api/v1/models/${model}/endpoints`, {
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
        });
        if (!response.ok) {
            console.warn(LOG_PREFIX, `Endpoint lookup for ${model} failed: HTTP ${response.status}`);
            return null;
        }
        const data = await response.json();
        return Array.isArray(data?.data?.endpoints) ? data.data.endpoints : null;
    } catch (error) {
        console.warn(LOG_PREFIX, `Endpoint lookup for ${model} failed`, error);
        return null;
    }
}

/**
 * Gets the endpoints of an OpenRouter model, cached for a few minutes. If a refresh fails,
 * the last successful result is used, however old.
 * @param {string} model OpenRouter model ID, e.g. "openai/gpt-5-mini"
 * @returns {Promise<OpenRouterEndpoint[]|null>} Endpoints, or null if they were never fetched successfully
 */
async function getModelEndpoints(model) {
    if (typeof model !== 'string' || !model.includes('/')) {
        return null;
    }

    const cached = endpointCache.get(model);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return cached.endpoints;
    }

    let pending = pendingLookups.get(model);
    if (!pending) {
        pending = fetchModelEndpoints(model).finally(() => pendingLookups.delete(model));
        pendingLookups.set(model, pending);
    }

    const endpoints = await pending;
    if (endpoints) {
        endpointCache.set(model, { at: Date.now(), endpoints });
        return endpoints;
    }
    return cached?.endpoints ?? null;
}

/**
 * Picks the endpoints of a model that serve a tier. When providers are pinned, only their endpoints
 * are used, in the order the providers were pinned.
 * @param {OpenRouterEndpoint[]} endpoints Model endpoints
 * @param {string} tier Service tier
 * @param {string[]} userProviders Providers selected in SillyTavern, in order
 * @returns {string[]} Endpoint tags, e.g. ["openai/flex"]
 */
function getTierTags(endpoints, tier, userProviders) {
    const tierEndpoints = endpoints.filter(e => e?.service_tier === tier && typeof e.tag === 'string' && e.tag);
    const tags = userProviders.length === 0
        ? tierEndpoints.map(e => e.tag)
        : userProviders.flatMap(provider => tierEndpoints
            .filter(e => String(e.provider_name).toLowerCase() === String(provider).toLowerCase())
            .map(e => e.tag));
    return [...new Set(tags)];
}

/**
 * Lists the non-standard tiers a model offers.
 * @param {OpenRouterEndpoint[]} endpoints Model endpoints
 * @returns {string[]} Tier values
 */
function getOfferedTiers(endpoints) {
    return Object.keys(TIERS).filter(tier => endpoints.some(e => e?.service_tier === tier));
}

/**
 * Rewrites the provider order of an outgoing OpenRouter request so the tier endpoints are tried first.
 * @param {object} data Chat Completion request about to be sent
 */
async function onChatCompletionSettingsReady(data) {
    // Snapshot, so changing the settings while this request waits for the lookup only affects later requests
    const { tier, fallback } = getSettings();
    if (!tier || data?.chat_completion_source !== 'openrouter') {
        return;
    }

    const model = data.model;
    const endpoints = await getModelEndpoints(model);
    void updateStatus();

    if (!endpoints) {
        const message = `Couldn't check whether ${model} offers ${TIERS[tier]}, so this request uses normal routing.`;
        console.warn(LOG_PREFIX, message);
        if (!fallback) {
            toastr.warning(message, 'OpenRouter Service Tier');
        }
        return;
    }

    const userProviders = Array.isArray(data.provider) ? data.provider : [];
    const tags = getTierTags(endpoints, tier, userProviders);
    if (tags.length === 0) {
        console.debug(LOG_PREFIX, `${model} has no ${TIERS[tier]} endpoint - sending as is`);
        return;
    }

    if (fallback) {
        data.provider = [...new Set([...tags, ...userProviders])];
        if (userProviders.length === 0) {
            // No providers were pinned, so any provider is fine after the tier endpoints
            data.allow_fallbacks = true;
        }
    } else {
        data.provider = tags;
        data.allow_fallbacks = false;
    }

    console.info(LOG_PREFIX, `Routing ${model} via ${data.provider.join(', ')} (fallbacks: ${data.allow_fallbacks})`);
}

/**
 * Shows which tiers the selected model offers and whether the chosen tier will be used.
 */
async function updateStatus() {
    const requestId = ++statusRequestId;
    const status = document.getElementById('or_service_tier_status');
    const select = document.getElementById('or_service_tier_select');
    if (!status || !(select instanceof HTMLSelectElement)) {
        return;
    }

    const { chatCompletionSettings: oai, mainApi } = SillyTavern.getContext();
    const settings = getSettings();
    const setOptionLabels = (/** @type {string[]|null} */ offered) => {
        for (const option of select.options) {
            const label = option.dataset.label ?? option.textContent;
            option.textContent = offered && option.value && !offered.includes(option.value) ? `${label} (not offered by this model)` : label;
        }
    };

    if (mainApi !== 'openai' || oai?.chat_completion_source !== 'openrouter') {
        setOptionLabels(null);
        status.textContent = 'Inactive: only applies to OpenRouter under Chat Completion.';
        return;
    }

    // No lookups while Off: nothing is sent to OpenRouter's API until a tier is chosen
    if (!settings.tier) {
        setOptionLabels(null);
        status.textContent = 'Off: requests use normal routing.';
        return;
    }

    const model = oai.openrouter_model;
    status.textContent = `Checking ${model || 'model'}…`;
    const endpoints = await getModelEndpoints(model);
    if (requestId !== statusRequestId) {
        return;
    }

    if (!endpoints) {
        setOptionLabels(null);
        status.textContent = model
            ? `Couldn't check the tiers of ${model} right now. It will be checked again on the next message.`
            : 'No model selected.';
        return;
    }

    const offered = getOfferedTiers(endpoints);
    setOptionLabels(offered);

    const offeredText = offered.length ? offered.map(t => TIERS[t]).join(', ') : 'standard only';
    const userProviders = Array.isArray(oai.openrouter_providers) ? oai.openrouter_providers : [];
    const tags = getTierTags(endpoints, settings.tier, userProviders);
    let usage;
    if (tags.length) {
        usage = `${TIERS[settings.tier]} will be used via ${tags.join(', ')}.`;
    } else if (offered.includes(settings.tier)) {
        usage = `${TIERS[settings.tier]} is not offered by your selected providers, so requests use normal routing.`;
    } else {
        usage = 'Requests use normal routing.';
    }
    status.textContent = `${model} offers: ${offeredText}. ${usage}`;
}

function renderSettings() {
    const controls = `
        <select id="or_service_tier_select" class="text_pole">
            <option value="" data-label="Off (normal routing)">Off (normal routing)</option>
            <option value="flex" data-label="Flex: cheaper, lower priority">Flex: cheaper, lower priority</option>
            <option value="priority" data-label="Priority: faster, pricier">Priority: faster, pricier</option>
            <option value="ultrafast" data-label="Ultrafast: OpenAI only, pricier">Ultrafast: OpenAI only, pricier</option>
        </select>
        <label class="checkbox_label marginTopBot5" for="or_service_tier_fallback" title="If the tier endpoint can't serve the request, use the model's other endpoints.">
            <input id="or_service_tier_fallback" type="checkbox" />
            <span>Fall back to standard endpoints</span>
        </label>
        <small id="or_service_tier_status" class="or-service-tier-status"></small>`;

    // Preferred spot: in the OpenRouter connection settings, right under "Model Providers"
    const providersBlock = document.getElementById('openrouter_providers_chat')?.parentElement;
    if (providersBlock) {
        providersBlock.insertAdjacentHTML('afterend', `
        <div class="or-service-tier-settings">
            <h4>
                <span>Service Tier</span>
                <a href="https://openrouter.ai/docs/guides/features/service-tiers" target="_blank" rel="noopener noreferrer" class="note-link-span fa-solid fa-circle-question" title="Only used when the selected model offers the tier."></a>
            </h4>
            ${controls}
        </div>`);
    } else {
        const container = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
        container?.insertAdjacentHTML('beforeend', `
        <div class="or-service-tier-settings">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>OpenRouter Service Tier</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">${controls}</div>
            </div>
        </div>`);
    }

    const settings = getSettings();
    const { saveSettingsDebounced } = SillyTavern.getContext();

    $('#or_service_tier_select').val(settings.tier).on('change', function () {
        settings.tier = String($(this).val());
        saveSettingsDebounced();
        void updateStatus();
    });

    $('#or_service_tier_fallback').prop('checked', settings.fallback).on('input', function () {
        settings.fallback = !!$(this).prop('checked');
        saveSettingsDebounced();
    });

    // Provider selection changes which tier endpoints apply
    $(document).on('change', '#openrouter_providers_chat', () => { void updateStatus(); });
}

(function init() {
    const { eventSource, eventTypes } = SillyTavern.getContext();

    renderSettings();
    eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, onChatCompletionSettingsReady);

    // Listeners are awaited in turn, so status refreshes must not hold up the event
    for (const event of [eventTypes.CHATCOMPLETION_MODEL_CHANGED, eventTypes.CHATCOMPLETION_SOURCE_CHANGED, eventTypes.OAI_PRESET_CHANGED_AFTER, eventTypes.MAIN_API_CHANGED, eventTypes.APP_READY]) {
        if (event) {
            eventSource.on(event, () => { void updateStatus(); });
        }
    }

    void updateStatus();
})();
