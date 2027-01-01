# xiaochucaptcha

可自托管的图片验证码识别服务，配套油猴脚本 **9.3.0** 与 FastAPI 服务 **3.2.0**。默认自动发现常规图片验证码、识别并填入对应输入框，**不自动提交表单**。支持算术、Canvas、手动选图、截图粘贴、本地图片、双图分析、结果反馈和网址黑白名单。

公开版本不预置识别服务器，也不提供公共 API Key。使用者需要部署自己的服务，并在脚本设置中配置连接。源码、脚本和更新元数据不包含私人服务器地址或部署记录。

## 安装与使用

1. 从 [GitHub Release](https://github.com/cwxsss/husky-captcha-server/releases/latest) 下载并安装 `xiaochucaptcha.user.js`。后续安装和更新地址均指向 GitHub Release。
2. 打开油猴菜单「设置与诊断」，填写自己的识别服务地址和客户端 API Key，选择「保存并诊断」。例如 `https://captcha.example.com` 仅为格式示例，需要替换为自己的地址。仅接受 origin，不带路径、查询串、片段或登录信息；HTTP 仅用于本机调试。
3. 刷新含有常规图片验证码的网页。脚本自动寻找图片与输入框并填写，右下角显示处理状态。在「设置与诊断 → 自动识别并填入验证码」可关闭自动处理，也可用网址开关和黑白名单限制启用范围。

| 菜单 | 用途 |
|---|---|
| 手动辅助识别 | 选择同源图片、核对预览，按需选择输入框，识别后填写。未选框时可复制结果。 |
| 管理黑白名单 | 查看网址命中状态，添加、编辑、撤销、导入或导出规则。 |
| 更多识别工具 | 粘贴截图、本地图片、双图分析、最近结果、复制或反馈。 |
| 设置与诊断 | 服务地址、按地址保存的客户端凭据、语言、自动识别开关及诊断。 |

自动模式根据图片特征、关联标签、局部结构和位置匹配，排除标识、头像和二维码。动态出现、图片刷新及 Canvas 重绘时重新检查；同图去重，旧结果不写入新验证码。保留用户输入，自动填写的旧值可随验证码刷新替换。处理不抢焦点、不打开预览面板，不点击提交按钮或模拟回车。

只将匹配到的图片发送至已配置服务，不发送网页内容或输入框文字。无服务地址、密钥或可靠匹配时不请求识别服务。含糊关系、跨域图片读取受限、内嵌页或封闭 Shadow DOM 等特殊情况可用手动识别或截图粘贴。失败或空结果不会反复请求同图。最近图片和结果仅保留在标签页内存，重新打开结果或反馈不再次填写。

升级保留本地语言、名单和站点偏好。服务地址和密钥需在设置中明确配置，凭据不跨地址自动复用。旧版导入支持网址规则和兼容的站点偏好，不导入旧凭据、服务地址或元素绑定。

## 自托管

Linux 需要 Docker Compose v2 和 Python 3。在克隆的仓库中执行：

```bash
bash deploy.sh
```

首次部署在本地生成 `.env.private` 中的客户端与管理密钥，创建数据目录及内部网络。请保留并自行备份 `.env.private`、`config.json` 和 `data/`。部署脚本包含模型预检、SQLite 在线备份、升级检查和容器就绪检查。

API 在 Docker 内部网络 `xiaochucaptcha-edge` 上使用 `xiaochucaptcha-backend:7070`。需自行配置 HTTPS 反向代理并接入该网络。客户端使用业务 API 和客户端密钥；管理接口及管理密钥用于自有运维。此仓库不包含特定主机的证书、反向代理或 systemd 配置。

不使用 Docker 时，采用 Python 3.11，在项目外的虚拟环境安装 `requirements.txt`，以环境变量配置 `CAPTCHA_AUTH__API_KEY`、`CAPTCHA_AUTH__ADMIN_KEY` 后运行 `python -m app`。默认监听本机接口，端口为 7070。其他配置由 `config.json` 和 `CAPTCHA_分区__字段` 环境变量控制。

默认单个计算任务，最多 4 个等待任务。请求上限 8 MiB，每张图最多 400 万像素。默认不保存原始样图或事件；运行记录保留 14 天，反馈保留 30 天。升级前备份数据，保留前一镜像用于失败恢复。首次部署与构建需要联网获取锁定依赖和模型。

## 接口

请求使用各自的 `X-Api-Key`。成功响应含 `ok`、`data`，错误含 `error.code`。

| 接口 | 用途 |
|---|---|
| GET /health/live、/health/ready | 容器存活与就绪检查 |
| GET /api/v1/version、/api/v1/capabilities、/api/v1/config | 版本、模式、功能及限制 |
| GET /api/userscript/health | 客户端组件诊断 |
| POST /api/v1/recognize | general、numeric、english、alphanumeric、mixed、chinese、math |
| POST /api/v1/image-pair | 双图位移分析 |
| POST /api/v1/feedback | 正确性及纠正反馈 |
| GET /admin/stats | 自有运维统计 |
| POST /admin/reload | 重载允许修改的配置 |

保留 `/captcha`、`/api/slide/solve`、`/captcha-feedback` 等兼容接口。相同内容和请求编号在短期进程缓存内复用回执，缓存过期后的已保存编号返回 409，避免重复计费。准确率取决于样本和模型，反馈覆盖率不能代替有标注样本的准确率。

## 开发与验证

Python 3.11 按 `requirements-dev.txt` 安装，运行：

```bash
python -m ruff check app tests
python -m ruff format --check app tests
python -m unittest discover -s tests -v
python -m tests.quality_benchmark
```

Node 22 在 `userscript` 中执行 `npm ci`、`npm run build`、`npm test`。编辑 `userscript/src`，生成 `xiaochucaptcha.user.js` 和 `.meta.js`，使用 `node build.cjs --check` 核对一致性。

安装 Edge 后，在 `userscript` 中运行 `npm run test:autofill` 和 `npm run test:auto`。使用隔离浏览器与模拟请求，不需要真实密钥、不提交表单，覆盖动态刷新、去重、旧回执、输入保护、Canvas、开关及规则。

完整本地 API 浏览器回归为 `node tests/browser.cjs`，需独立服务及 `CAPTCHA_SERVER__PORT`、`CAPTCHA_AUTH__API_KEY` 环境变量。测试仅使用模拟或本地服务，不需要公共识别服务器。构建依赖、临时库及打包中间文件应放在源码之外。
