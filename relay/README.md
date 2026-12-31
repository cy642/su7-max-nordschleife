# 广州游戏中继

游戏客户端使用 TLS WebSocket 和子协议 `nordrun.v1`。首包提供角色和房间派生标识，收到 `ready` 后只交换二进制密文。中继不持有房间密钥，无账户接口，不提供网站或通用转发。设备通过心跳确认重要操作，车辆位置使用最新一帧。

## 运行与维护

- 服务器为 Ubuntu 24.04，使用 Python 3.12 和 websockets 17.4。服务文件在本目录，服务端入口为 `/opt/nordrun/server.py`，解释器在 `/opt/nordrun-env/bin/`。
- 证书通过 Certbot 5.12.1 签发，用系统凭据加载证书链和私钥。短期 IP 证书使用独立 HTTP 验证，验证端口为 80，游戏端口为 443。不要把私钥、证书账户或命令执行记录提交到仓库。
- `nordrun-renew.timer` 每天检查两次证书，有随机延时。实际续签后会重启游戏中继以读取新证书，在线玩家可能短暂重连。查看状态可用 `systemctl status nordrun.service nordrun-renew.timer`，演练可用 `/opt/nordrun-env/bin/certbot renew --cert-name nordrun --dry-run`。
- `src/ws-relay.mjs` 的 `activeRelays` 在 2027 年 6 月 29 日 00:00 UTC 停止向新房间推荐租期将满的 IP。若续租，先确认该地址和证书仍归自己控制，再更新截止日、重新构建和发布。若提前释放，请先从游戏中移除节点。公共线路可继续提供入房服务。

## 复测

在仓库根目录，用安装了 websockets 16 或 17 的 Python 运行 `python -B relay/test_server.py`。这两项本地测试不访问公网。客户端测试用 `node --test`。

线上测试用 `tests/browser_arcade.py relay items`。将环境变量 `NORDRUN_PREVIEW` 设为 1 时，浏览器使用本地构建的游戏并模拟 Pages 和 Android 的页面来源，实际网络仍连接公网。指定 `EXPECT_RELAY=广州中继` 可要求两端都选中广州。
