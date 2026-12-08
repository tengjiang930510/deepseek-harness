---
description: "Mirror Web MCP configuration into the project dotenv file for OpenAI service deployment."
kind: "package-bundle"
---

# t4y-mcp-env-sync

English | [中文](README.zh.md)

## Summary

This Web-only bundle loads the [OpenAI service dotenv mirror](../t4y-openai-service/README.md). Source launches discover it under `tsy-custom-plugins`; restart `pnpm dsh web` after installation.

## Configuration

The `mcp-env-sync` row accepts `webConfigPath`, `envPath`, `debounceMs`, and `lockWaitMs`. Defaults select the current Harness home's Web patch, this checkout's `.env`, a 100 ms notification delay, and a 10-second writer-lock deadline. Only enabled literal MCP entries are mirrored; profile includes and JavaScript are not evaluated.

## Operation

Startup and later profile saves atomically replace the `OPENAI_SERVICE_MCP_SERVERS` assignment. Other dotenv entries and comments retain their bytes, duplicate MCP assignments are consolidated, and the resulting file has owner-only permissions. Cooperating writes are serialized by a file lock. Removing or disabling all Web MCP servers writes `{}`. A missing source leaves dotenv untouched; invalid source or a write failure is reported without logging endpoints or credentials.

Web is authoritative for this JSON while the plugin runs. Restart the OpenAI service after edits to load the saved environment value. Watcher errors require a Web restart. Unloading closes the watcher, clears its timer, and drains any active write. No OpenAI listener or background chat task is started by this bundle.
