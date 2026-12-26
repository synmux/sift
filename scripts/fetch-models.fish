#!/usr/bin/env fish

for model in \
    bonsai-2:27b \
    bonsai-2:2b \
    bonsai-2:4b \
    bonsai-2:9b \
    clef-2:35b-a3b-nvfp4 \
    d3:27b-nvfp4 \
    d3:4b \
    d3.1-nano:2b \
    embeddinggemma-2:latest \
    frob/qwen3.5-instruct:4b \
    gemma4:12b-it-qat \
    gemma4:12b-mlx \
    gemma4:26b-mlx \
    gemma4:31b-mlx \
    gemma4:e2b \
    gemma4:e2b-it-qat \
    gemma4:e2b-mlx \
    gemma4:e4b \
    gemma4:e4b-it-qat \
    gemma4:e4b-mlx \
    gpt-oss:120b \
    gpt-oss:20b \
    granite4.2:3b \
    hf.co/bartowski/fastino_GLiDE-9B-GGUF:Q4_K_M \
    hf.co/ggml-org/vllm-d3-mini-GGUF:Q4_K_M \
    hf.co/InternScience/Agents-A1-4B-Q8_0-GGUF:Q8_0 \
    inkling-2-mini:26b-a5b \
    inkling-2-mini:26b-a5b-dflash2-nvfp4 \
    lfm2.5:8b \
    lfm3-vl:2b \
    mimo-v2.6:9b \
    minicpm-v4.6:1b \
    ministral-3:14b-instruct-2512-q4_K_M \
    ministral-3:3b \
    ministral-3:8b \
    mistral-5-nano:95b-a7b \
    mistral-small3.2:24b \
    mistral:latest \
    muse-glimmer-1.5:30b \
    muse-glimmer:30b-mlx \
    muse-glimmer:30b-q4_K_M-dflash \
    nemotron-3.5-decision:8b \
    nemotron-3.5-super:120b-a12b-nvfp4 \
    olmo-3.1:32b-instruct-q4_K_M \
    phonon:40m-en \
    phonon:40m-multilingual \
    phonon:latest \
    pplx-decider-flash:4b \
    pplx-decider:27b \
    qwen3:4b-instruct-2507-q4_K_M \
    qwen3.5:2b \
    qwen3.5:9b \
    qwen3.6:35b-a3b-mtp-q4_K_M \
    qwen3.8:27b \
    qwen3.8:27b-mtp-q4_K_M \
    qwen4:35b-a3b \
    tev1:4b
    ollama pull $model; or echo "Failed: $model"
end

for model in \
    google/gemma-4-12b \
    google/gemma-4-12b-qat \
    google/gemma-4-26b-a4b \
    google/gemma-4-31b \
    google/gemma-4-e2b \
    google/gemma-4-e2b-qat \
    google/gemma-4-e4b \
    google/gemma-4-e4b-qat \
    https://huggingface.co/bartowski/fastino_GLiDE-9B-GGUF@q4_k_m \
    https://huggingface.co/bartowski/MiMo-V2.6-Distill-Qwen-9B-GGUF@q4_k_m \
    https://huggingface.co/ggml-org/Clef-2-GGUF@q4_k_m \
    https://huggingface.co/ggml-org/embeddinggemma-2-GGUF@q8_0 \
    https://huggingface.co/ggml-org/NVIDIA-Nemotron-3.5-Decision-8B-GGUF@q4_k_m \
    https://huggingface.co/ggml-org/vllm-d3-GGUF@q4_k_m \
    https://huggingface.co/ggml-org/vllm-d3-mini-GGUF@q4_k_m \
    https://huggingface.co/ggml-org/vllm-d3-mini-GGUF@q8_0 \
    https://huggingface.co/InternScience/Agents-A1-4B-Q8_0-GGUF@q8_0 \
    https://huggingface.co/Jakevin/pplx-decider-flash-v1.2-GGUF@q8_0 \
    https://huggingface.co/LiquidAI/LFM2.5-8B-A1B-GGUF@q4_k_m \
    https://huggingface.co/openbmb/MiniCPM-V-4.6-gguf@q4_k_m \
    https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf@q2_0 \
    https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf@q2_0 \
    https://huggingface.co/prism-ml/Ternary-Bonsai-2-4B-gguf@q2_0 \
    https://huggingface.co/prism-ml/Ternary-Bonsai-2-9B-gguf@q2_0 \
    https://huggingface.co/turintech/pplx-decider-27B-Artemis-GGUF@q4_k_s \
    https://huggingface.co/unsloth/Olmo-3.1-32B-Instruct-GGUF@q4_k_m \
    ibm/granite-4.1-3b@q4_k_m \
    liquid/lfm3-vl-2b \
    meta/muse-glimmer \
    meta/muse-glimmer-1.5 \
    mistralai/ministral-3-14b \
    mistralai/ministral-3-3b@q4_k_m \
    mistralai/ministral-3-8b@q4_k_m \
    mistralai/mistral-5-nano-preview \
    mistralai/mistral-7b-instruct-v0.3 \
    mistralai/mistral-small-3.2@q4_k_m \
    nvidia/nemotron-3.5-super-vl@q4_k_m \
    openai/gpt-oss-120b \
    openai/gpt-oss-20b \
    qwen/qwen3-4b-2507 \
    qwen/qwen3.5-2b@q4_k_m \
    qwen/qwen3.5-4b \
    qwen/qwen3.5-9b@q4_k_m \
    qwen/qwen3.6-35b-a3b \
    qwen/qwen3.8-27b \
    qwen/qwen4-35b-a3b@q4_k_m \
    thinkingmachines/inkling-2-mini
    lms get --yes --gguf $model && echo "Succeeded GGUF: $model"
    or echo "Failed GGUF: $model"
    lms get --yes --mlx $model && echo "Succeeded MLX: $model"
    or echo "Failed MLX: $model"
end
