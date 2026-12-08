---
kind: upgrade-guide
description: "Source OpenAI service startup removes local model overrides and uses project model routes."
---

# OpenAI service project model routes

English | [中文](guide.zh.md)

## Change

Source `pnpm dsh openai` startup removes `openai-server.config.models` from `~/.dsh/profiles/openai/cordis.patch.yml` under the active Harness home. Model routes and their MCP permissions inherit `tsy-custom-plugins/t4y-openai-service/cordis.patch.yml`. Other local settings remain. Changed profile files receive an owner-only backup beside the original before replacement. Web and Desktop profiles are unaffected.

## Migration

1. Move any model routes you want to keep into the project's OpenAI service patch before starting. Include provider, model, tool permissions, token limits and per-model `mcpServers`.
2. Run `pnpm run build`, then restart `pnpm dsh openai`. A cleanup message identifies the backup when a local model override was removed. Subsequent clean starts do not rewrite the file.
3. Check that the local OpenAI profile no longer contains that model override and verify the intended public model ids through `/v1/models`. Explicit `--patch` overlays remain supported.
