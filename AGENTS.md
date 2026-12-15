# 发布与日报维护

发布前检查 Git diff，提交本次代码和对应的 regression tests。保留无关的本地改动，禁止通过清理、隐藏改动或切到旧 worktree 绕过检查。

用 `npm run deploy -- --dry-run` 验证当前 HEAD。正式发布使用 `npm run deploy`。禁止直接执行 `cf deploy`。所有入口保持共用 deploy.sh 的隔离构建和检查。发布后核对 Git SHA 与承载 100% 流量的 Worker Version ID。校验失败时先查 Cloudflare deployments，避免重复部署。

日报变更必须覆盖 11 个 Crypto 走势、timeout、retry、Retry-After、fallback 过期、缺失告警和缓存恢复。任何板块缺失或使用缓存走势时 latest TTL 为 300 秒，完整时为 86400 秒。历史快照保持 7 天且不可变。分别检查 brief_sent 的 quality 和 brief_degraded 日志。仅验证时不要触发实际群发。
