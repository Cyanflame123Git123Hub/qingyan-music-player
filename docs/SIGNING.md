# Windows 代码签名与 SmartScreen 说明

## 为什么会提示“发布者未知”

Windows SmartScreen 的判断依据不是文件名或图标，而是 **Authenticode 数字签名 + 证书信誉**：

- 未签名 → 必然提示“无法识别的应用 / 发布者未知”；
- 已签名但证书信誉不足（新 OV 证书、下载量低）→ 仍可能提示；
- EV 代码签名证书通常可较快建立信誉；
- 自签名证书只有在目标机器手动信任该证书后才不提示，**不适合对外分发**。

因此：**无法通过修改代码“优化掉”SmartScreen 提示；正解是使用受信任的代码签名证书。**

## 当前构建行为

`scripts/build-electron.cjs` 会检测以下环境变量：

| 变量 | 用途 |
|---|---|
| `CSC_LINK` / `WIN_CSC_LINK` | 代码签名证书（`.pfx` 路径，或 base64 内容） |
| `CSC_KEY_PASSWORD` / `WIN_CSC_KEY_PASSWORD` | 证书密码 |
| `AZURE_TENANT_ID` | 使用 Azure Trusted Signing 时启用签名分支 |

- 未检测到凭据：构建**未签名**产物（仍会写入图标、版本信息），并打印警告；
- 检测到凭据：自动追加 `--config.win.signExecutable=true` 与
  `--config.win.verifyUpdateCodeSignature=true`，对**主程序 exe + NSIS 安装包**签名。

> 注意：Azure Trusted Signing 还需要在 `package.json` 的 `build.win` 中配置
> `azureSignOptions`（endpoint / codeSigningAccountName / certificateProfileName），
> 仅设置环境变量不足以完成签名。

## 方案一：OV / EV 代码签名证书（推荐对外分发）

1. 向 DigiCert、Sectigo、GlobalSign 等 CA 购买 **OV 或 EV Code Signing** 证书；
2. 导出 `.pfx`（EV 硬件令牌 / 云 HSM 场景按 CA 指引配置）；
3. 以环境变量构建（不要把证书提交到仓库）：

```powershell
$env:CSC_LINK = 'C:\secrets\qingyan-signing.pfx'
$env:CSC_KEY_PASSWORD = '********'
node scripts/build-electron.cjs
```

4. 验证签名：

```powershell
Get-AuthenticodeSignature 'release\青焰音乐日记 Setup 2.0.0-alpha.exe' |
  Format-List Status, StatusMessage, SignerCertificate
Get-AuthenticodeSignature 'release\win-unpacked\青焰音乐日记.exe' |
  Format-List Status, SignerCertificate
```

`Status` 应为 `Valid`，`SignerCertificate.Subject` 应包含公司主体。

### 信誉现实

- **EV 证书**：通常能较快获得 SmartScreen 信誉，但仍不保证 100% 立即消失；
- **OV 证书**：需要持续下载量与时间积累信誉；
- 新证书、刚换证书、下载量很低时，短期仍可能提示，这是 SmartScreen 的声誉机制，不是构建错误。

## 方案二：Azure Trusted Signing（微软云签名）

适合有实体与历史记录的组织，按月付费、无需硬件令牌。步骤：

1. 在 Azure 创建 Trusted Signing 账户与证书配置文件；
2. 配置服务主体，注入 `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`；
3. 在 `package.json` 增加：

```json
"win": {
  "azureSignOptions": {
    "endpoint": "https://xxx.codesigning.azure.net",
    "codeSigningAccountName": "your-account",
    "certificateProfileName": "your-profile"
  }
}
```

4. 运行构建并同样用 `Get-AuthenticodeSignature` 验证。

## 方案三：内部试用（自签名）

仅限公司内网 / 测试机：

```powershell
$cert = New-SelfSignedCertificate -Type CodeSigningCert `
  -Subject "CN=Qingyan Music (Internal)" `
  -CertStoreLocation Cert:\CurrentUser\My `
  -NotAfter (Get-Date).AddYears(2)
$pwd = ConvertTo-SecureString -String 'change-me' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath .\qingyan-internal.pfx -Password $pwd
```

- 用 `CSC_LINK` 指向该 pfx 构建；
- 目标机器需把该证书导入“受信任的根证书颁发机构”，否则仍会提示；
- **不要**把自签名产物发给外部用户。

## 方案四：暂不签名时的使用方式

- 安装包：点击“更多信息” → “仍要运行”；
- 单个文件：右键 → 属性 → 勾选“解除锁定”；
- 企业环境：由管理员通过 AppLocker / WDAC / SmartScreen 策略放行。

这些只是绕过，不是修复；对外发布仍建议完成代码签名。

## CI 建议

- 证书与密码放 CI Secrets（`CSC_LINK`、`CSC_KEY_PASSWORD`），绝不入库；
- 构建后增加签名校验步骤，`Status != Valid` 直接失败；
- 同时校验 `win-unpacked/青焰音乐日记.exe` 与安装包，避免只签安装包；
- 保留 `blockmap` 与安装包一起发布，自动更新依赖其完整性。
