# 素材署名

- 车辆基于 Ddiaz Design 制作的 [2024 Xiaomi SU7 Max](https://sketchfab.com/3d-models/2024-xiaomi-su7-max-db30dd1e254243b4ba002c6ce65df052)。来源文件保留作者元数据。通过 [3d-car-viewing](https://github.com/jiaxiantao/3d-car-viewing) 取得 GLB。海湾蓝车漆、灯具、可动尾翼、方向盘、仪表与远景几何为游戏内改编。原车模及改编车模按 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 许可，仅限非商业使用。
- SU7 标准版、SU7 Ultra 和 YU7 GT 为游戏车型改编，复用上述 SU7 Max 素材并调整车身、轮圈、空气动力学附件与视点，改编继续沿用 CC BY-NC-SA 4.0。Ultra 的造型参考[小米 SU7 Ultra](https://www.xiaomiev.com/ultra)，YU7 GT 参考[小米集团发布材料](https://ir.mi.com/static-files/3e95bb2c-b5c0-4c11-98ab-fc15c913210c)。
- Vision GT 的可驾驶几何、座舱、灯组和材质为本游戏独立制作，外形参考[小米概念展车官方图集](https://www.xiaomiauto.com/global/xiaomivgt)。概念车性能为游戏调校值。
- 车身规格参考[小米汽车官方配置表](https://s1.xiaomiev.com/activity-outer-assets/0328/env/SU7%E5%8F%82%E6%95%B0%E9%85%8D%E7%BD%AE%E8%A1%A8328.pdf)。本作为非官方赛车游戏。
- 路线采用 [maciejb2k 的北环 Touristenfahrten GeoJSON](https://github.com/maciejb2k/nurburgring-nordschleife-geojson)。地形使用 [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)。轨迹重采样和高程平滑用于游戏。路宽、设施和物理响应均作近似。
- 天空与环境光使用 Greg Zaal 的 [Kloppenheim 03](https://polyhaven.com/a/kloppenheim_03)，路面和草地使用 [Asphalt Track](https://polyhaven.com/a/asphalt_track) 与 [Grass Ground](https://polyhaven.com/a/grass_ground)。Poly Haven 以 [CC0](https://polyhaven.com/license) 发布以上素材。游戏对贴图进行了缩放、调色和压缩。
- 针叶树使用 rubberduck 的 [High-res tree textures](https://opengameart.org/content/high-res-tree-textures)，以 CC0 发布。游戏从图集中提取树种并烘焙树影。
- 渲染引擎为 [Three.js](https://threejs.org/)，遵循 MIT 许可，版权声明随游戏嵌入。
- 电驱、行车气流、雨声、碎石、轮胎打滑、鸣笛、启动信号、操作确认、Boost、超车、碰撞、护栏刮擦、观众欢呼共 13 个音效由 OpenAI Sound 为本游戏生成。经剪辑、均衡、动态处理和压缩后保存在 `src/audio/` 内。电驱声为游戏设计，未使用实车录音。回溯声由 Boost 音效倒放而成。
- 好友赛使用 [PeerJS](https://peerjs.com/) 和 WebRTC。PeerJS 与依赖的许可声明随游戏嵌入。联网时使用 PeerServer Cloud 匹配房间，并在默认网络配置之外加入 [Cloudflare STUN](https://developers.cloudflare.com/realtime/turn/faq/) 帮助双方建立连接。
