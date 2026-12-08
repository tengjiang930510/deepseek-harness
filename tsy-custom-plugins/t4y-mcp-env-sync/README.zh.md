---
description: "将网页 MCP 配置同步到项目 dotenv 文件，供 OpenAI 服务部署使用。"
kind: "package-bundle"
---

# t4y-mcp-env-sync

English | [中文](README.md)

## 概述

此 bundle 仅在 Web 加载[OpenAI 服务的 dotenv 同步插件](../t4y-openai-service/README.zh.md)。源码启动会在 `tsy-custom-plugins` 中发现它，安装后重启 `pnpm dsh web`。

## 配置

`mcp-env-sync` 条目接受 `webConfigPath`、`envPath`、`debounceMs` 和 `lockWaitMs`。默认使用当前 Harness 主目录的 Web patch、本项目的 `.env`、100 毫秒通知延迟和 10 秒写锁时限。只同步启用的字面 MCP 声明，不求值 profile include 或 JavaScript。

## 运行

启动及后续 profile 保存会原子替换 `OPENAI_SERVICE_MCP_SERVERS` 赋值。其他 dotenv 变量和注释保留原始字节，重复 MCP 赋值会被合并，输出文件仅允许所有者访问。遵守文件锁的写入会串行执行。删除或停用全部 Web MCP 时写入 `{}`。来源不存在时不修改 dotenv，来源无效或写入失败时报告错误，日志不输出连接地址或凭据。

插件运行时以 Web 配置为准。修改后重启 OpenAI 服务，加载已保存的环境变量。监听器错误需要重启 Web。卸载时关闭监听器、清除定时器并等待正在执行的写入结束。此 bundle 不启动 OpenAI 监听端口或后台聊天任务。
