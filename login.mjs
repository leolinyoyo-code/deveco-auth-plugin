#!/usr/bin/env node
// DevEco Code 登录助手 —— 在你的电脑上跑一次，拿到 jwtToken
// 用法： node deveco-login.mjs
// 需要： Node 18+（自带 fetch），无需 npm install，无需安装 DevEco

import http from "node:http";
import crypto from "node:crypto";
import { exec } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STUDIO = "https://cn.devecostudio.huawei.com";
const APP_ID = "1008";
const PORTS = [10101, 34567, 34568, 34569, 34570];
const TIMEOUT_MS = 10 * 60 * 1000;
const AUTH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "zh-CN",
};

const hex = () => crypto.randomUUID().replace(/-/g, "");

function listenOn(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

async function pickServer() {
  let last;
  for (const p of PORTS) {
    try {
      return await listenOn(p);
    } catch (e) {
      last = e;
    }
  }
  throw new Error(
    `端口全被占用（${PORTS.join(", ")}）：${last?.message ?? last}\n` +
      `是不是 DevEco Code / 别的登录窗口还开着？关掉再试。`
  );
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
    req.on("error", () => resolve(b));
  });
}

function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? `start "" "${url}"`
      : process.platform === "darwin"
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

async function authGet(url, headers = {}) {
  const res = await fetch(url, {
    headers: { ...AUTH_HEADERS, ...headers },
    redirect: "manual",
  });
  return { status: res.status, text: await res.text() };
}

// tempToken -> JWT（长期凭据）
async function jwtFor(tempToken) {
  const q = new URLSearchParams({
    tempToken: String(tempToken).split("&")[0],
    site: "CN",
    version: "1.0.0",
    appid: APP_ID,
  });
  const { status, text } = await authGet(
    `${STUDIO}/authrouter/auth/api/temptoken/check?${q}`
  );
  if (status !== 200) throw new Error(`换取 JWT 失败：HTTP ${status}\n${text.slice(0, 300)}`);
  const jwt = text.trim();
  if (jwt.split(".").length !== 3) {
    throw new Error(`华为没返回 JWT，原文：${text.slice(0, 300)}`);
  }
  return jwt;
}

// JWT -> 30 分钟 accessToken + 账号信息
async function checkJwt(jwt, refresh) {
  const { status, text } = await authGet(
    `${STUDIO}/authrouter/auth/api/jwToken/check`,
    { refresh: refresh ? "true" : "false", jwtToken: jwt }
  );
  if (status === 401 || status === 403) {
    throw new Error(`华为拒绝这次登录（HTTP ${status}），请重新登录`);
  }
  if (status !== 200) throw new Error(`校验 JWT 失败：HTTP ${status}\n${text.slice(0, 300)}`);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`校验返回不是 JSON：${text.slice(0, 300)}`);
  }
  const info = body?.userInfo;
  if (!body?.status || !info?.accessToken) {
    throw new Error(
      `华为不再接受这个 JWT。原始返回：${JSON.stringify(body).slice(0, 400)}`
    );
  }
  return {
    access: info.accessToken,
    realName: String(info.realName) === "true",
    nationalCode: String(info.nationalCode ?? "").trim().toUpperCase(),
    userName: info.userName,
    userId: info.userId,
    raw: body,
  };
}

async function main() {
  const server = await pickServer();
  const port = server.address().port;
  const state = hex();
  const url = `${STUDIO}/console/DevEcoIDE/apply?port=${port}&appid=${APP_ID}&code=${state}`;

  console.log("");
  console.log("=".repeat(72));
  console.log("  用 HUAWEI ID 登录（中国大陆账号 + 已实名认证）");
  console.log("=".repeat(72));
  console.log("");
  console.log("  如果浏览器没自动打开，手动复制这个地址：");
  console.log("");
  console.log("  " + url);
  console.log("");
  console.log(`  回调端口：127.0.0.1:${port}（本机，10 分钟内有效）`);
  console.log("");
  console.log("  登录完成后这个窗口会自动出结果，不用你操作。");
  console.log("=".repeat(72));
  console.log("");

  openBrowser(url);

  const tempToken = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("10 分钟内没等到登录回调，已超时。重新跑一次脚本即可。"));
    }, TIMEOUT_MS);

    server.on("request", async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") {
        res.writeHead(404);
        return res.end("Not Found");
      }
      const body = req.method === "POST" ? await readBody(req) : "";
      const params = body.trim() ? new URLSearchParams(body) : u.searchParams;

      if (params.get("code") !== state) {
        res.writeHead(400);
        return res.end("Bad Request");
      }
      const quit = params.get("quit");
      if (quit === "true" || quit === "access_denied") {
        res.writeHead(302, { Location: `${STUDIO}/console/DevEcoCode/loginFailed` });
        res.end();
        clearTimeout(timer);
        return reject(new Error("你在浏览器里取消了登录"));
      }
      const t = params.get("tempToken");
      const siteId = params.get("siteId");
      if (!t) {
        res.writeHead(302, { Location: `${STUDIO}/console/DevEcoCode/loginFailed` });
        res.end();
        clearTimeout(timer);
        return reject(new Error("登录页没带回 tempToken"));
      }
      if (siteId && siteId !== "1") {
        res.writeHead(302, { Location: `${STUDIO}/console/DevEcoCode/loginFailed` });
        res.end();
        clearTimeout(timer);
        return reject(
          new Error(`这不是中国大陆站点账号（siteId=${siteId}），DevEco Code 只服务大陆账号`)
        );
      }
      res.writeHead(302, { Location: `${STUDIO}/console/DevEcoCode/loginSuccess` });
      res.end();
      clearTimeout(timer);
      resolve(t);
    });
  });

  server.close();
  console.log("✓ 收到登录回调，正在换取凭据...\n");

  const jwt = await jwtFor(tempToken);
  console.log(`✓ 拿到 JWT（${jwt.length} 字符）`);

  let info = await checkJwt(jwt, false);
  if (!info.realName) {
    console.log("  华为第一次说未实名，按 DevEco Code 的做法强制刷新再查一次...");
    info = await checkJwt(jwt, true);
  }

  console.log("");
  console.log("-".repeat(72));
  console.log(`  账号：      ${info.userName ?? "(未返回)"}`);
  console.log(`  userId：    ${info.userId ?? "(未返回)"}`);
  console.log(`  国家代码：  ${info.nationalCode || "(未返回)"}`);
  console.log(`  实名认证：  ${info.realName ? "✓ 已实名" : "✗ 未实名"}`);
  console.log(`  access：    ${String(info.access).slice(0, 12)}…（30 分钟有效）`);
  console.log("-".repeat(72));
  console.log("");

  if (info.nationalCode && info.nationalCode !== "CN") {
    console.log("✗ 这个账号不是中国大陆站点账号，DevEco Code 不服务。");
    console.log("  换个大陆 HUAWEI ID 再试。\n");
    process.exit(2);
  }
  if (!info.realName) {
    console.log("✗ 华为判定这个 HUAWEI ID 还没完成实名认证。");
    console.log("");
    console.log("  去这里做实名（身份证 + 人脸，几分钟）：");
    console.log("  https://id.cloud.huawei.com  →  账号与安全  →  实名认证");
    console.log("");
    console.log("  做完后等 1-2 分钟，再跑一次这个脚本。");
    console.log("");
    console.log("  注意：如果那里显示「已实名」，说明实名信息挂在另一个 HUAWEI ID 上，");
    console.log("        你扫码登录的不是那个号。\n");
    // 仍然把 JWT 存下来，方便排查
    const out = path.join(os.homedir(), ".deveco-jwt.txt");
    fs.writeFileSync(out, jwt + "\n", { mode: 0o600 });
    console.log(`  （这次的 JWT 已存到 ${out}，仅供排查）\n`);
    process.exit(3);
  }

  const out = path.join(os.homedir(), ".deveco-jwt.txt");
  fs.writeFileSync(out, jwt + "\n", { mode: 0o600 });
  console.log("=".repeat(72));
  console.log("  ✓ 登录成功！JWT 已保存到：");
  console.log("    " + out);
  console.log("");
  console.log("  把下面整段（一整行，很长）复制给我：");
  console.log("=".repeat(72));
  console.log("");
  console.log(jwt);
  console.log("");
  console.log("=".repeat(72));
  console.log("");
}

main().catch((e) => {
  console.error("");
  console.error("✗ " + (e?.message ?? e));
  console.error("");
  process.exit(1);
});
