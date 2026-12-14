# deveco-auth-plugin

**DevEco Code（华为）的内置模型，接进 magpie / OpenCode。**

和社区那个插件最大的区别：**它不在服务器上跑 OAuth 登录。**

华为的登录回调是 `http://127.0.0.1:<端口>/callback`，只能落在**浏览器所在的那台机器**上。
所以服务器（VPS / 容器 / NAS）永远等不到回调 —— 这就是之前一直「无法登录」的根本原因。

这里的做法反过来：**你在自己的电脑上跑一次 `scripts/login.mjs` 拿到 `jwtToken`，然后把它粘进 magpie。**
之后 magpie 用这个 jwtToken 自己换 30 分钟的 accessToken，到期前 5 分钟自动续，不用再登录。

---

## 目录结构

```
.
├── index.mjs              # 插件入口：magpie / OpenCode 的钩子、token 缓存与续期
├── opencode.mjs           # OpenCode 1.x / magpie host 的导出面
├── package.json
├── src/
│   ├── constants.mjs      # 端点、客户端版本、提示文案
│   ├── auth.mjs           # jwtToken → accessToken（checkJwt）
│   ├── chat.mjs           # 请求改写与转发（header、ses_/msg_ id、流式分流）
│   ├── models.mjs         # modelConfig → 模型列表
│   ├── usage.mjs          # 积分 / 额度窗口
│   ├── ids.mjs            # ses_/msg_ 形状的 id 生成
│   └── region.mjs         # 欧洲时区判定（451）
├── scripts/
│   └── login.mjs          # 在你自己电脑上跑，拿 jwtToken
└── test/
    └── plugin.test.mjs    # 离线测试（假华为，无需账号）
```

---

## 开发

```bash
npm test          # 跑离线测试
npm run login     # 本地登录拿 jwtToken
```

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

1. **中国大陆 HUAWEI ID**（`nationalCode` 必须是 `CN`）
2. 不在欧洲时区使用（插件会返回 `451`）

> **关于实名认证**：官方 DevEco Code 客户端会检查 `userInfo.realName`，
> 但**实测不用实名也能调通** —— 华为照样签发 accessToken、照样返回模型、照样出结果。
> 所以本插件**不把实名当门槛**，只把 `realName` 的值显示在用量里供参考。
> 只有在调用真的被拒时，才需要去 <https://id.cloud.huawei.com> 补实名。

---

## 用法

插件提供**两种登录方式**，取决于 magpie 跑在哪台机器：

| magpie 跑在 | 用哪种 | 要不要跑命令 |
|---|---|---|
| **你自己的电脑**（有桌面） | 面板里点「Sign in with HUAWEI ID」 | **不用**，点一下自动完成 |
| **服务器**（VPS / NAS / Docker） | 本地跑 `npm run login` 拿 jwtToken 再填 | 要，30 天一次 |

> 原因：华为把浏览器跳回 `http://127.0.0.1:<port>/callback`。这个回环地址永远指
> **浏览器所在的那台机器**。magpie 和浏览器在同一台电脑上时它天然通；magpie 在
> 服务器上时，那个回环属于你的电脑，服务器永远收不到。
> 所以插件在无桌面环境里**不会显示**自动登录选项，只留粘贴方式。

### 方式 A：magpie 在你自己电脑上（全自动）

```bash
magpie plugin add github:leolinyoyo-code/deveco-auth-plugin
magpie plugin login deveco
```

选「Sign in with HUAWEI ID」，浏览器自动打开华为登录页，登录完回调自动落回本机，
magpie 直接变成 signed in。**全程不需要跑任何命令、不需要粘 token。**

### 方式 B：magpie 在服务器上

#### 第一步：在自己电脑上拿 jwtToken

需要 Node 18+。**不需要装 DevEco，不需要 npm install。**

```bash
node scripts/login.mjs      # 或 npm run login
```

它会：

1. 在本机 `127.0.0.1:10101` 起监听（被占用就自动换 34567–34570）
2. 自动打开浏览器到华为登录页
3. 你登录 → 华为 POST 回调到本机 → 脚本自动换 JWT
4. 成功就打印一长行 `jwtToken`，同时存到 `~/.deveco-jwt.txt`

看到终端里打印出那一长行 `jwtToken`，复制下来（实名与否都会给）。

#### 第二步：装进 magpie

```bash
magpie plugin add github:leolinyoyo-code/deveco-auth-plugin
```

然后在 magpie 的插件页里给 `deveco` 填上一步拿到的 `jwtToken`（就是那个长字符串）。

或者命令行：

```bash
magpie plugin login deveco
```

#### 第三步：用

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
| `Complete HUAWEI real-name verification` | 旧版插件/官方客户端的判定。**本插件不会因为这个报错**，未实名照常可用；真被拒时才去 <https://id.cloud.huawei.com> 补实名 |
| `DevEco Code only serves mainland China HUAWEI IDs` | 登录的不是大陆站点账号，换号 |
| `HUAWEI ID no longer accepts this sign-in` | jwtToken 过期了（几天~几周），重跑 `scripts/login.mjs` |
| `451 Unavailable For Legal Reasons` | 服务器在欧洲时区，改 `TZ=Asia/Shanghai` |
| `X-DevEco-Task is too long` | 老版本插件的问题；本插件已把 id 压到 30 字符 |
| 登录页打不开 / 一直转圈 | 公司网络拦了华为域名，换手机热点试试 |
| `scripts/login.mjs` 报端口全被占用 | 关掉 DevEco Code 或别的登录窗口再试 |

---

## 关于「一账号一个刷新者」

华为那边一旦有新的刷新成功，旧的 refresh 就失效。所以：

- **别同时**在电脑上跑 `scripts/login.mjs` 并在 magpie 里用同一个 jwtToken 刷新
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
