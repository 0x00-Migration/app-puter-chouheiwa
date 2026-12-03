# 同源内置文本编辑器

本目录是 MIT 许可的新实现，不加载外部编辑器、CDN 或字体。Puter 上游仍为 AGPL-3.0。

运行入口为 /builtin/editor/index.html；seed.sql 在上游迁移后注册 migration-owned
editor 应用及 txt 的 Open With 候选。名称冲突时不覆盖其他应用。

backend/editor-attach.js 由可信父页 preload 加载。它核对上游进程记录、应用 UID、
UIWindow 的 data-file_uid 和实例 ID，并先执行真实 fs.stat 鉴权。
iframe 参数不能选择文件。父页原生 SDK 执行 read/save，后端继续检查账号 ACL。
关闭、导航和登录身份改变会使绑定失效。ready 握手处理初次读取早于绑定的时序。

请求只接受 read/save，校验 origin、source、instance、request ID，串行处理并限制
2 MiB 与 4096 个请求 ID。SDK 错误不会泄露到子页。子页 CSP 禁止网络连接。
保存前比较原字节并复核路径 UID，保存后读回；不是原子 CAS，不支持协同编辑。
失败保留文本，重读和关闭的放弃修改确认在编辑器内显示。

UTF-8 严格解码，拒绝 NUL 与无效 UTF-8。BOM 保留为编码元数据，textarea 显示 LF；
未改动换行保持原样，新换行沿用原文件第一个分隔符。空文件可编辑。
Ctrl/Cmd+S 保存；没有新建或另存为。

真实账号、Open With、保存、权限和双窗口验收方法见项目根 README。
内存 SDK contract test 不能代替真实 Puter 验收。
