---
kind: upgrade-guide
description: "源码 OpenAI 服务启动会清理本机模型覆盖，使用项目模型路由。"
---

# OpenAI 服务的项目模型路由

English | [中文](guide.md)

## 变更

源码 `pnpm dsh openai` 启动会从当前 Harness 主目录下的 `~/.dsh/profiles/openai/cordis.patch.yml` 移除 `openai-server.config.models`。模型路由及其 MCP 权限继承 `tsy-custom-plugins/t4y-openai-service/cordis.patch.yml`，其他本机配置保留。修改前会在原文件旁创建仅所有者可访问的备份，Web 和 Desktop profile 不受影响。

## 迁移

1. 启动前，将需要保留的模型路由迁入项目的 OpenAI 服务 patch，包括 provider、model、工具权限、token 限制及各模型的 `mcpServers`。
2. 执行 `pnpm run build`，再重启 `pnpm dsh openai`。清理本机模型覆盖时会输出备份位置，之后已经清理的启动不会重复写文件。
3. 检查本机 OpenAI profile 中已无该模型覆盖，再通过 `/v1/models` 核对需要的公开模型 ID。显式 `--patch` 叠加配置仍可使用。
