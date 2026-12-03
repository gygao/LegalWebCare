# Legal Web Care

静态官网部署到 Cloudflare Pages。Pages Functions 将询盘保存到美国 D1，再由 `forms@域名` 发送通知到 `hello@域名`。在 Resend Inboxes 登录收信和回复。

## 本地开发

需要 Node.js 22.13 或更高版本。在终端先进入网站目录，再复制下一整行启动本地预览。

```sh
npm ci && npm test && npm run dev
```

打开 `http://localhost:8788`。本地环境使用 Cloudflare 的 Turnstile 测试密钥和本地 D1，可用虚构资料提交询盘。此环境不配置 Resend 密钥，提交后通知状态会记为 `failed`。自动化测试使用模拟的邮件服务覆盖成功和失败两条路径。

`wrangler.json` 供本地 Pages 开发使用，生产项目以 Cloudflare 后台的设置为准。

## 首次上线

1. 在 Cloudflare 添加正式域名并确认 DNS 已生效。创建 Turnstile 组件，将正式域名加入允许的主机名。
2. 在 Resend 添加正式域名，按面板给出的记录验证发信并开启收信，创建 `hello@域名` 的 Inbox。创建一个仅可从该域名发信的 API key。
3. 在项目根目录执行以下命令，创建 Pages 项目和美国数据库。

   ```sh
   npx wrangler login
   npx wrangler pages project create legal-web-care --production-branch main
   npx wrangler d1 create legal-web-care-inquiries --jurisdiction=us
   npx wrangler d1 migrations apply legal-web-care-inquiries --remote
   ```

4. 在 Pages 项目的 Production 设置中添加绑定和变量。

   | 名称 | 类型 | 值 |
   | --- | --- | --- |
   | `DB` | D1 绑定 | `legal-web-care-inquiries` |
   | `SITE_DOMAIN` | 文本变量 | 正式域名，不带 `https://` |
   | `TURNSTILE_SECRET_KEY` | Secret | 正式 Turnstile 组件的服务端密钥 |
   | `RESEND_API_KEY` | Secret | Resend 域名发信密钥 |

5. 复制 `.env.example` 为 `.env.local`，设置正式的 `SITE_DOMAIN` 和 Turnstile 公开的 `TURNSTILE_SITE_KEY`。在这里仅填写公开值，服务端密钥存放在 Pages 的 Secrets 中。
6. 运行 `npm run deploy`，然后在 Pages 添加相同的正式域名。打开正式 HTTPS 地址进行验收，Turnstile 的生产表单只在绑定的正式域名接收提交。

## 验收和处理漏发

- 在手机和电脑上打开正式网站，用可控制的外部邮箱提交虚构测试询盘。确认 D1 有记录，Resend Inbox 收到通知，点击回复后测试邮箱收到从 `hello@域名` 发来的邮件。
- 用测试邮箱直接发信到 `hello@域名`，确认邮件进入同一个 Inbox。测试空白或错误字段，确认无效提交被拦截。
- 当通知提交失败时，从 D1 控制台查找未完成通知并在 Resend Inbox 手动联系访客。`accepted` 表示 Resend 接收了发送请求，实际投递状态在 Resend 中查看。

  ```sql
  SELECT id, created_at, firm_name, email, firm_url, plan_interest, message, notification_status
  FROM inquiries
  WHERE notification_status IN ('failed', 'pending')
  ORDER BY created_at DESC;
  ```
