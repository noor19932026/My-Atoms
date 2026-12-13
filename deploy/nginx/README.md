# Atoms Mini 子路径部署

公网入口为 [https://polanking.com/atoms-mini](https://polanking.com/atoms-mini)，原站点和 Say Stride 保留各自的路由。

## 应用版本

1. 在新发布目录创建不受 Git 跟踪的 `.env.production.local`，只写入下一行公开路径配置。继续由现有服务的环境文件提供模型密钥和数据目录。
2. 在新版本目录安装依赖并运行 `npm run build`，生产进程使用同一目录启动，监听 3098。构建前和启动时的路径必须一致。根路径开发时留空即可。

```dotenv
NEXT_PUBLIC_ATOMS_BASE_PATH=/atoms-mini
```

Next 的 Link 和路由导航接收应用内部路径。原生请求、EventSource、iframe、分享链接和数据运行时共用 `src/lib/app-path.ts` 中的路径设置。数据库内的相对发布路径保持原值，可在切换部署位置后继续使用。

## 反向代理

把本目录下三个 `*.conf` 文件放到 `/etc/nginx/snippets/`。在已有的 polanking.com 站点内，每个 server 只加入对应的 include，保留其他站点规则。

```nginx
# HTTP 80
include /etc/nginx/snippets/atoms-mini-http-redirect.conf;

# HTTPS 443
include /etc/nginx/snippets/atoms-mini.conf;
```

HTTPS 配置保留前缀，代理到本机 3098。只有 Next 静态构建资源沿用长缓存。动态页面、预览和会话接口禁止共享缓存。生成任务使用事件流，代理关闭响应缓冲。

## 更新后检查

- 保存原配置和旧发布目录。确认没有进行中的生成任务，切换应用服务前检查数据目录保持不变。
- 检查 `http://127.0.0.1:3098/atoms-mini` 和 `/atoms-mini/api/resources`。通过 `nginx -t` 后再平滑重载。
- 从公网验证主站、`/say-stride/`、平台首页、讨论历史和资源库。用独立浏览器检查作品预览、访客链接和数据请求，路径应始终以 `/atoms-mini` 开头。
- 如需回退，恢复原站点配置并通过配置检查后重载，再将应用服务切回旧目录。保留现有数据和模型配置。
