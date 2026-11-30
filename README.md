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

**Fall back to standard endpoints** (on by default): if the tier endpoint can't serve the request, OpenRouter uses the model's other endpoints. Turn it off to only ever use the tier endpoint; requests then fail when it's unavailable.

## How it works

SillyTavern doesn't send `service_tier` for OpenRouter, so the extension uses the other way OpenRouter offers to pick a tier: it puts the tier endpoint (e.g. `openai/flex`, `google-ai-studio/priority`) at the front of the provider order, right before the request is sent.

- The model's endpoints are read from OpenRouter's public `/models/{model}/endpoints` API and cached for 10 minutes.
- If you pinned providers in SillyTavern's **Model Providers**, only tier endpoints from those providers are used, and your providers stay in the order after them.
- Only OpenRouter under Chat Completion is affected. Text Completion and other sources are left alone.

OpenRouter bills each request by the tier that actually served it; you can check it on your OpenRouter activity page.
