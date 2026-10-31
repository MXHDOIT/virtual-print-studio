# 后台与打印客户端协议

此文档约定本地后台、管理页和打印画面的通信。所有任务使用现有 PrintTask；后台决定排队和完成统计，前端 PrintController 只推进动画。服务默认监听 127.0.0.1:8080。

## 页面与请求

- `/admin.html?scene=workshop`：工坊后台管理页面，不执行打印。
- `/?mode=live&source=server&scene=workshop`：唯一工坊打印执行窗口，关闭本地自动模拟。
- `/?scene=workshop&auto=0`：工坊单机调试页。移除 `scene=workshop` 可继续使用原有场景。
- `GET /api/state`：返回 State。
- `POST /api/mock`：`{count:1, priority:0}`；count 为 1～100，priority 为 0～10。返回 `{results:Result[]}`。
- `POST /api/tiers/mock`：`{tier:4,count:1,priority:0}`；显式模拟四档任务，count 为 1～10。字段与返回值详见 [四档打印后台协议](tier-backend.md)。
- `POST /api/rules`：保存完整评论及第三/四档礼物规则，成功返回最新 State；规则同时通过 WebSocket 广播。
- `POST /api/interactions/mock`：`{kind:"like",count:20,nickname:"体验观众"}` 或 `{kind:"gift",giftEffect:"halo",count:1,nickname:"体验观众"}`。数量为 1～1000 的整数；giftEffect 为 `sparkle` / `halo` / `celebration`；返回 Result。只产生模拟互动，不收费。
- `POST /api/tasks`：`{task:PrintTask, priority:0}`，返回 Result。
- `POST /api/control`：`{action:"pause",value:true}` / `speed` 数值 / `capacity` 整数 / `auto` 布尔 / `interval` 秒 / `clear` / `reset`，返回 State。清空仅处理等待任务；重置清除统计、任务和场景并关闭自动事件。
- `POST /api/session`：`{token:"…"}`，配置访问令牌时用于设置 HttpOnly 会话 Cookie；本地默认不要求令牌。
- `GET /api/health`：基础存活状态。
- `POST /api/douyin/callback`：平台签名回调；独立于管理会话。

修改请求需同源 Origin，JSON 类型；WebSocket 也需同源 Origin。开发时由 Vite 代理 `/api` 和 `/ws`。部署到非回环地址时必须配置访问令牌与显式允许来源。

## WebSocket

连接 `/ws?role=observer` 或 `/ws?role=printer`。只能有一个 printer 连接；第二个收到 `{type:"error",code:"worker_busy",message:"…"}` 并关闭。observer 仅接收状态，不领取或完成任务。

服务端发送：`{type:"state",state:State,lease:"当前连接的租约标识"}`。lease 对 observer 为空字符串。首次连接、任务/控制变更、完成或断线后广播最新状态。printer 仅在收到 state 且 lease 非空后推进动画。

printer 发送完成回执：`{type:"complete",epoch:"…",dispatchId:"…",taskId:"…",lease:"…"}`。服务端响应 `{type:"ack",taskId:"…",dispatchId:"…",accepted:true}`；重复的有效回执不会重复增加完成数。错误回执返回 accepted:false。下一条 state 可能先于 ack 到达，客户端必须按 active 任务变化处理。

工坊客户端在整趟运输、入站及本档展示全部完成后发送回执；第四档包含装礼、关门、升顶开盒及展示结束。打印完成本身不提前结束后台任务。暂停会冻结工坊运输和展示，打印速度不改变这些动作的时长。

printer 可发送 `{type:"progress",epoch:"…",dispatchId:"…",lease:"…",phase:"printing",progress:0.5}`；进度只作展示，不决定完成。

## 数据结构

```typescript
interface Job { task: PrintTask; priority: number; sequence: number; dispatchId: string }
interface Result { accepted: boolean; reason?: string; duplicate?: boolean }
interface State {
  epoch: string;
  revision: number;
  config: { paused:boolean; speed:number; maxWaiting:number; auto:boolean; interval:number };
  stats: { received:number; accepted:number; completed:number; rejected:number; duplicate:number; cleared:number };
  waiting: Job[];
  active: Job | null;
  workerOnline: boolean;
  progress: { phase:string; progress:number };
  users: { userId:string; nickname:string; accepted:number; completed:number }[];
  interactions: {
    revision:number; likes:number; gifts:number;
    channels: Record<'like'|'sparkle'|'halo'|'celebration', {
      sequence:number; total:number; nickname:string; source:'mock'|'live'; count:number;
    }>;
  };
  rules: { commentKeyword:string; tier3Gift:{id:string;name:string}; tier4Gift:{id:string;name:string} };
  integration?: { douyinConfigured:boolean; keyword:string; roomConfigured:boolean; giftEffectsConfigured:boolean; followSupported:false };
}
```

优先级高者先出队，同优先级 FIFO；活动任务不会被抢占。每个事件默认只生成一个任务。任务与去重记录均在内存，有界保存；重启会清空。断线保留活动任务，原页面重连继续或补发完成回执；页面刷新会重新展示未确认的活动任务。epoch 随重置/进程启动变化，旧回执失效。后台不得在失联时自行将任务视为完成。

评论精确匹配后台配置文案（初始默认“打印”）后创建第一档任务。礼物优先精确匹配第三/四档的 `sec_gift_id`，每条有效消息只入队一张卡片，不能同时进入旧独立效果通道；档位不会自动提高优先级，也不改变评分算法或打印速度。第二档关注仅支持本地模拟，`integration.followSupported` 为 `false`。任务的 `tier`、第四档 `giftId` 与持久化规则详见 [四档打印后台协议](tier-backend.md)。

点赞和未匹配第三/四档、但匹配旧装饰配置的礼物仍更新独立互动通道，这部分不创建打印任务。评分为程序生成的娱乐数值，不是抖音用户数据或真实评价。未配置密钥和房间时回调禁用；真实推送仍需官方权限与直播间挂载。礼物标识必须来自本应用核验的 `sec_gift_id`；详见 [回调说明](douyin-callback.md)。

旧独立互动通道有独立的有界去重记录，每条有效事件增加通道 sequence，并将数量累计到 total 和 likes/gifts。WebSocket 合并状态时，客户端使用 total 差值合并反馈，不逐条重放；高频重复同类事件刷新效果。首次连接同步基线，不补播旧效果；新 epoch 清除视觉和计数。独立互动效果不随打印速度及暂停开关停止，但页面隐藏/图形不可用时不渲染；工坊中的列车、第四档装礼与站顶展示则遵循工坊暂停状态。现阶段不是离线礼物履约系统。

提案参考效果：`sparkle` 保留既有协议标识，仅对应仙女棒文字致谢最长 4 秒，不生成 3D 装饰；`halo` 为金色圆环 1 秒；`celebration` 为金色绽放 3 秒。点赞灯带为 2 秒。礼物名称及参考价格不表示本应用已开通。

互动文字采用最新反馈，任意新事件可以更新旧提示。同类尚未结束的反馈会合并数量并刷新时长，合并数量显示为合计，不全部归给最后一个昵称。
