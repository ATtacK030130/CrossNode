# Crossnode 内测一次性激活服务器

零外部依赖（基于 Node 24 内置 `node:http` + `node:crypto` + `node:sqlite`），支持：
- **一人一码、激活即焚**：SQLite `BEGIN IMMEDIATE` 原子事务，激活成功后该码永久失效（再次使用返回 `409 CODE_ALREADY_USED`）。
- **设备硬件绑定**：签发绑定 `MachineGuid`（Windows）/ `IOPlatformUUID`（macOS）的 Ed25519 离线授权证书，拷贝到其他电脑无法使用；已激活设备断网也可长期使用。
- **远程吊销**：管理员可随时吊销某个测试者，客户端下次联网收到服务器签名回执后自动锁定。

## 1. 一键部署

### Docker Compose（推荐）
```bash
cd services/beta-activation-server
docker compose up -d
docker compose logs -f
```

### 或直接裸跑 Node 24+
```bash
cd services/beta-activation-server
DATA_DIR=./data PORT=8787 node server.mjs
```

首次启动会自动生成 Ed25519 密钥对与管理员 Token：
- 私钥：`data/keys/beta-private.pem`（**绝对不要泄露**）
- 公钥：`data/keys/beta-public.b64`（打包客户端时通过 `--beta-license-pubkey` 嵌入）
- 管理员口令：`data/keys/admin-token.txt`

> 生产环境建议前面挂 Nginx / Caddy 配 HTTPS 域名（如 `https://beta.yourdomain.com`）。

## 2. 批量生成一次性激活码

```bash
# 查看健康状态与公钥
node cli.mjs health --url https://beta.yourdomain.com

# 批量生成 10 个一次性激活码（无限期、自动带测试者名称水印）
node cli.mjs generate \
  --url https://beta.yourdomain.com \
  --token "<ADMIN_TOKEN>" \
  --labels "张三,李四,王五" \
  --watermark "Crossnode 内测 · {label}"

# 查看已激活 / 未使用 / 已吊销状态
node cli.mjs list --url https://beta.yourdomain.com --token "<ADMIN_TOKEN>"

# 吊销某位测试者
node cli.mjs revoke --url https://beta.yourdomain.com --token "<ADMIN_TOKEN>" --tester "beta-xxxxxx"
```

## 3. 打包带在线一次性激活的客户端

### Windows（在 Windows x64 上执行）
```powershell
node scripts/build-installer.ts --protected --unsigned `
  --beta-activation-url https://beta.yourdomain.com `
  --beta-license-pubkey "<beta-public.b64 内容>" `
  --beta-watermark "Crossnode 内测" `
  --require-beta-license
```

### macOS（在 Mac 上执行）
```bash
node scripts/build-macos.ts --protected \
  --beta-activation-url https://beta.yourdomain.com \
  --beta-license-pubkey "<beta-public.b64 内容>" \
  --beta-watermark "Crossnode 内测" \
  --require-beta-license
```
