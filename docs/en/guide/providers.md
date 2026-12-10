# Model Providers

Open **Models** under **Configuration** in the sidebar. First select the provider type that matches the model service you actually use, then enter its API URL and key. The type determines how 4torm prepares requests; changing only the URL or model name cannot replace choosing the right type.

## Add Models

Select **Add Provider** and choose a preset. Presets include OpenAI Compatible, DeepSeek, Kimi, Alibaba Cloud Model Studio, Zhipu AI, and MiniMax, as well as local inference services such as LM Studio, llama.cpp, Ollama, and vLLM. You can edit the name, URL, and key afterward. Leave the key empty if your local service does not require one.

Select **Fetch Model List**, then choose the models you want to use in 4torm. If the service does not expose a complete list, add the exact model ID supplied by that service manually.

Model discovery, capability tests, conversations, and compaction all run on the backend. In an API URL, `127.0.0.1` refers to the machine running the backend. A `404` from model discovery may mean the service does not expose a model-list endpoint; it does not by itself prove that chat is unavailable.

## Configure and Test

![Model provider configuration and capability tests](/images/guide/providers.webp)

Start with the default provider parameters and per-model configuration. Change a parameter only when your service or model explicitly requires it. If the model list loads and capability tests pass but an actual conversation fails, check whether the per-model parameters form a combination the service does not accept.

The dedicated DeepSeek type defaults to **8,192 output tokens** and allows at most **393,216**. Context capacity and the output limit are separate settings; a million-token context capacity is not a valid value for maximum output.

The **Image input** test sends a sample image. A normal model response shows that the endpoint accepted the request. Recognition can be checked separately on a real task. If the endpoint explicitly rejects image input, the test reports a rejection. Authentication, connection, image format, and size errors are reported separately. When image input support is unknown, Monsoon still sends the current attachments and newly read tool images.

When the model and core request settings stay the same, reasoning can continue in its native format where supported. After a model change or a change to the endpoint, credentials, protocol, or generation settings, the next request uses plain text for readable reasoning from earlier messages. Provider-specific signed and encrypted blocks stay scoped to the original execution chain. For a generic compatible endpoint, set `modelReasoningHistory` per model through the model configuration API or the provider configuration file. Supported values are `auto`, `omit`, `reasoning`, `reasoning_content`, and `reasoning_details`.
