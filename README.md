# deveco-auth-plugin

**DevEco Code（华为）的内置模型，接进 magpie / OpenCode。**

和社区那个插件最大的区别：**它不在服务器上跑 OAuth 登录。**

华为的登录回调是 `http://127.0.0.1:<端口>/callback`，只能落在**浏览器所在的那台机器**上。
所以服务器（VPS / 容器 / NAS）永远等不到回调 —— 这就是之前一直「无法登录」的根本原因。

这里的做法反过来：**你在自己的电脑上跑一次 `login.mjs` 拿到 `jwtToken`，然后把它粘进 magpie。**
之后 magpie 用这个 jwtToken 自己换 30 分钟的 accessToken，到期前 5 分钟自动续，不用再登录。

---

## 认证链路

```
jwtToken（长期，几天~几周）
   └─► GET /authrouter/auth/api/jwToken/check?refresh=true
            └─► accessToken（30 分钟）
                     └─► Authorization: Bearer <accessToken>   → 每次请求
```

| 环节 | 端点 |
|---|---|
| 换 access | `GET https://cn.devecostudio.huawei.com/authrouter/auth/api/jwToken/check` |
| 模型列表 | `GET /codeGenie/modelConfig?localVersion=0&pluginVersion=CLI.0.3.1-stable` |
| 对话（流式） | `POST /sse/codeGenie/maas/v2/chat/completions` |
| 对话（非流式） | `POST /sse/codeGenie/maas/v2/no-stream/chat/completions` |
| 用量 | `POST /codeGenie/credit/query` |

必带请求头（华为会校验）：

```
Authorization: Bearer <accessToken>
Session-Id / x-deveco-session : ses_…（≤32 字符）
x-deveco-task                 : msg_…（≤32 字符，同一轮对话内不变）
x-deveco-client               : deveco-code@0.3.1-stable
User-Agent                    : deveco/0.3.1-stable
```

> 华为对 `Session-Id` / `x-deveco-task` 有 **32 字符硬上限**，超了直接报
> `X-DevEco-Task is too long`。插件会把调用方传进来的长 id 压成 `ses_`/`msg_`
> 形状的 30 字符 id，不用你操心。

---

## 前置条件

和 DevEco Code 官方要求一致，少一样都不行：

1. **中国大陆 HUAWEI ID**（`nationalCode` 必须是 `CN`）
2. **已完成实名认证**（华为返回的 `realName` 必须严格等于字符串 `"true"`）
3. 不在欧洲时区使用（插件会返回 `451`）

---

## 用法

### 第一步：在自己电脑上拿 jwtToken

需要 Node 18+。**不需要装 DevEco，不需要 npm install。**

```bash
node login.mjs
```

它会：

1. 在本机 `127.0.0.1:10101` 起监听（被占用就自动换 34567–34570）
2. 自动打开浏览器到华为登录页
3. 你登录 → 华为 POST 回调到本机 → 脚本自动换 JWT、查实名
4. 成功就打印一长行 `jwtToken`，同时存到 `~/.deveco-jwt.txt`

看到 `✓ 已实名` 就把那行长字符串复制下来。

### 第二步：装进 magpie

```bash
magpie plugin add github:leolinyoyo-code/deveco-auth-plugin
```

然后在 magpie 的插件页里给 `deveco` 填上一步拿到的 `jwtToken`（就是那个长字符串）。

或者命令行：

```bash
magpie plugin login deveco
```

### 第三步：用

```bash
magpie provider models deveco          # 看模型列表
```

模型 id 直接填在客户端里，比如 `deveco/GLM-5.3-DevEco`。

---

## 模型

模型列表是从你账号的 `modelConfig` 实时拉的，当前渠道通常只有两个：

| 模型 | 上下文 | 最大输出 | 输入 |
|---|---:|---:|---|
| `GLM-5.3-DevEco` | 170,000 | 32,000 | text |
| `DeepSeek-V4.1-Flash-1017` | 1,048,576 | 131,072 | text / image / video |

推理档位 `low` / `high` / `max` 会映射成模型的 variants，默认 `high`。

> 华为会随时增删模型（GLM-5.1 已于 2026-12-13 下架），所以插件不写死列表，
> 每次登录后从 `modelConfig` 拉。

---

## 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| `Complete HUAWEI real-name verification` | 账号没实名。去 <https://id.cloud.huawei.com> → 账号与安全 → 实名认证。做完重新跑 `login.mjs` 拿新 jwtToken |
| `DevEco Code only serves mainland China HUAWEI IDs` | 登录的不是大陆站点账号，换号 |
| `HUAWEI ID no longer accepts this sign-in` | jwtToken 过期了（几天~几周），重跑 `login.mjs` |
| `451 Unavailable For Legal Reasons` | 服务器在欧洲时区，改 `TZ=Asia/Shanghai` |
| `X-DevEco-Task is too long` | 老版本插件的问题；本插件已把 id 压到 30 字符 |
| 登录页打不开 / 一直转圈 | 公司网络拦了华为域名，换手机热点试试 |
| `login.mjs` 报端口全被占用 | 关掉 DevEco Code 或别的登录窗口再试 |

---

## 关于「一账号一个刷新者」

华为那边一旦有新的刷新成功，旧的 refresh 就失效。所以：

- **别同时**在电脑上跑 `login.mjs` 并在 magpie 里用同一个 jwtToken 刷新
- 拿完 jwtToken 后，电脑上那个登录窗口可以直接关掉，它不会再刷新

---

## 安全说明

- jwtToken 是**长期凭据**，等价于你账号在这套接口上的登录态，别外传
- 插件不记录、不上传 jwtToken；它只存在 magpie 的凭据存储里
- 本插件**非官方**，按 DevEco Code 自己的方式调用华为接口，可能不符合华为条款，
  接口也可能随时变。风险自负

---

## License

MIT
