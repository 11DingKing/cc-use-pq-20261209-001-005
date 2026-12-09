# 双枢纽货运交接台

值班班组可查询在途及待交接货件，按货站和标签组成交接草稿，核对航段、办理窗口和货件状态。确认时如果同票由另一班组先处理，页面保留草稿并显示本次变化，整组等待重新确认。成功后可以复查明细、下载交接凭证和按班次复核台账。站点、货件、航段、时刻及业务规则均为本地合成样本。

## 当地班段与业务日期

- 业务时刻 `at` 仍是从合成运营周期第 1 日 00:00 UTC 起算的分钟数（`0..10080`），航段有效窗口（截收、到站、最后接收）继续只按该 UTC 业务分钟判定，班段校验不替代航段窗口。
- 每个站点登记若干**人工班段**（`{id,station,label,start,end}`，`start/end` 为当地分钟-of-day；`start>end` 表示跨午夜段，半开区间，接班整点归新班）。种子班段：郑州 `cgo-night 00:00–09:00`、`cgo-day 09:00–18:00`、`cgo-evening 18:00–24:00`；卢森堡/布达佩斯各有早/中/晚三段。郑州临界 UTC 分钟 60（当地 09:00）落在 `west-21` 装机窗口 30–160 内。
- 草稿可携带人工登记的 `shift`（班段编号）与 `bizDate`（`YYYY-MM-DD`，办理地当地自然日）。服务端按 `at` 与站点 `offset` 推算**实际负责的一班**和当地日期：登记一致才签发预览指纹；旧班段在临界后继续提交时，预览返回 `shiftIssue.code='SHIFT_HANDOVER'` 及 `handoff`（新班 `shift/bizDate`、临界时刻），工作台显示“交给新班并重新核对”，保留全部货件行一键切换。
- 不带 `shift/bizDate` 的旧契约草稿仍可用，归属由服务端按时刻推算并盖到凭证上。每份已确认凭证永久记录 `shift/shiftLabel/bizDate/localTime`；CSV 同时给出 UTC 实际时刻（如 `第1日 23:20 UTC`）与办理地当地日期时刻（如郑州 `2026-12-10 07:20`），跨午夜/跨时区可对到同一实际时刻。
- `GET /api/options` 与 `GET /api/shifts?station=` 返回班段目录；`POST /api/shifts` 按站点登记或按编号重录班段（同站时间重叠返回 `409 SHIFT_OVERLAP`）。`GET /api/custody` 支持 `station/shift/bizDate/limit` 过滤；`GET /api/balance` 新增 `bizDate`，按办理地自然日换算 UTC 分钟区间（演示周期外的端点会夹紧并在 `dayRange.clamped` 标明）。
- 只浏览货件时首屏闭包仍只有 `overview` 与样式；班段工具代码在 `scans`/`evidence` 按需块及其共享的 `clock` 块中，打开“办理交接”或“交接凭证”才加载。

## 启动与验证

在 Node.js 22.23.4 的锁定运行环境中执行 `npm test`、`npm run build`，再用 `npm start` 打开本机地址 `http://127.0.0.1:4173`。可用 `PORT` 和 `CARGO_ARCHIVE` 指定端口与档案文件。演示采用本机单服务进程管理一份档案；恢复时重放已提交的交接组（凭证上的班段与业务日期归属随之恢复）。

`npm run acceptance` 用 Chromium 比较合包和拆包。两种发布都执行普通桌面及窄屏慢网工况，记录资源时序、实际字节、主线程阻塞和布局稳定性，并验证两班组争用、整组确认、下载和重启恢复。明细输出到 `observations/browser.json`。同一轮还会用固定 Chromium（可用 `CARGO_CHROMIUM` 指向已安装的固定 Chromium）在 full/split 两种发布上运行接班临界对照：原班在临界前（UTC 59 / 郑州当地 08:59 夜班）核对并确认一组、下载 CSV；下一班新终端按郑州站看到继承待办行，记录从接班查询到行可见的性能标记时长与队列实际传输字节；临界后旧草稿挂旧班段确认被 `SHIFT_HANDOVER` 拦截，经“交给新班”保留货件行重新核对确认；并校验 UTC 960 时郑州已是 `2026-12-10 00:00` 而卢森堡仍为 `2026-12-09 17:00`，以及 C10004 卢森堡装机（UTC 700）→ 郑州跨午夜接收（UTC 1400）的凭证/台账/下载归属。结果输出到 `observations/shifts.json`（含每项验收、时间、传输字节与下载校验）。`npm run acceptance:shifts` 可对 `build/` 的拆包发布单独复跑该场景。

## 业务规则

- UTC 业务分钟从合成运营周期第 1 日 00:00 UTC 起算。标签形如 `C10001`。发出站可在航段截收前装机；接收站可以在到站窗口内接收。接收完成后进入下一段或结清。
- 实物破损或单据不明时能暂停尚未发出的货，复核通过后可以解除。暂停以有效交接记录为准，不能在班组草稿里消除。
- `POST /api/preview` 接收 `station`、`at`、`lines`。每项是 `barcode`、`action`、可选的 `reason`。成功预览返回可用于确认的 `proof`。
- `POST /api/confirm` 接收 `requestId`、`draft`、`proof`。同一个确认编号及内容重试不会重新登记事件。旧稿货态改变时返回 409，并附重新检查信息。
- `GET /api/queue` 支持 `station`、`kind`、`phase` 和 `term`。`GET /api/cargo/<id>` 查询货件的航段与凭证线索。`GET /api/custody/<number>.csv` 下载已确认凭证。
- `GET /api/balance?station=cgo&first=0&last=1440` 的动作发生量只统计指定时间范围，当前逾期和暂停部分按最新货态判断，两者单位分别为票次和票数。
