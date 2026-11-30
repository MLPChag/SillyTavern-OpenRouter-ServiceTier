# OpenRouter Service Tier

A SillyTavern extension that uses OpenRouter's [service tiers](https://openrouter.ai/docs/guides/features/service-tiers) — **Flex** (cheaper, lower priority), **Priority** (faster, pricier) and **Ultrafast** (OpenAI only) — for Chat Completion requests.

The tier is only used when the selected model offers it. For any other model, requests are sent exactly as before.

## Install

In SillyTavern: **Extensions** → **Install extension** → paste this repository's URL.

Requires SillyTavern 1.15.0 or later. No server plugin or config change needed.

## Use

1. Select **OpenRouter** under **Chat Completion** and pick a model.
2. Under **Model Providers**, choose a **Service Tier**.

The line under it shows which tiers the selected model offers, and which endpoint will be used. Tiers the model doesn't offer are marked "not offered by this model". Model pages on OpenRouter show a `Flex` / `Fast` badge on tier endpoints.

**Fall back to standard endpoints** (on by default): if the tier endpoint can't serve the request, OpenRouter uses the model's other endpoints. Turn it off to only use the tier endpoint; requests then fail when it's unavailable (see the exceptions below).

## How it works

SillyTavern doesn't send `service_tier` for OpenRouter, so the extension uses the other way OpenRouter offers to pick a tier: it puts the tier endpoint (e.g. `openai/flex`, `google-ai-studio/priority`) at the front of the provider order, right before the request is sent.

- The model's endpoints are read from OpenRouter's public `/models/{model}/endpoints` API, directly from your browser, and cached for 10 minutes. Nothing is looked up while the tier is set to Off.
- If you pinned providers in SillyTavern's **Model Providers**, only tier endpoints from those providers are used, in the same order SillyTavern sends your providers, followed by your providers.
- Only OpenRouter under Chat Completion is affected. Text Completion and other sources are left alone.

OpenRouter bills each request by the tier that actually served it; you can check it on your OpenRouter activity page.

## Limitations

- **Failed lookups.** If OpenRouter's endpoint API can't be reached (5 second timeout), the last known endpoints for the model are reused, and the panel says they couldn't be refreshed. A failed lookup is retried after 30 seconds. If the model was never looked up successfully, the request is sent with normal routing; with fallback off, a warning pops up when that happens. The extension warns and lets the request go rather than stopping the whole generation.
- **Connection profiles used by other extensions.** Requests that extensions send through a Connection Manager profile skip the hook this extension uses, so they ignore the tier. Regular chat generations are covered.
- **Private endpoints.** If your OpenRouter workspace has a private endpoint for the model, OpenRouter can still use it when the tier endpoint fails, even with fallback off.
- **Website model setting.** With "Use OpenRouter website setting" as the model, the model isn't known in SillyTavern, so no tier is applied. Choose a specific model.
- **Server-side proxy.** The lookup goes from your browser to openrouter.ai, not through SillyTavern's server. If your browser can't reach openrouter.ai directly (for example, SillyTavern reaches it through `requestProxy`), the tier is only applied to models that were looked up successfully earlier in the session.
