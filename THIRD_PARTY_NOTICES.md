# 第三方资源与许可

## 木纹桌面

- 资源：Poly Haven — Wood Table
- 作者：Dimitrios Savva
- 资源页面：https://polyhaven.com/a/wood_table
- 许可：CC0 1.0，https://polyhaven.com/license
- 本地文件：`public/textures/wood-table-color.jpg`、`wood-table-normal.jpg`、`wood-table-roughness.jpg`
- 原始下载目录：https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/wood_table/
- 原始文件名：`wood_table_diff_1k.jpg`、`wood_table_nor_gl_1k.jpg`、`wood_table_rough_1k.jpg`

## Three.js

使用 Three.js 的标准几何体、材质、`RoundedBoxGeometry` 和 `RoomEnvironment`。许可为 MIT，完整许可保留于依赖中的 `node_modules/three/LICENSE`，同时提供 `public/licenses/three-LICENSE.txt` 随构建分发。

Copyright © 2010-2025 three.js authors.

来源：https://github.com/mrdoob/three.js/blob/dev/LICENSE

## 示例照片头像

`public/avatars/photo-01.jpg` 至 `photo-08.jpg` 为从 Unsplash 原图服务取得的 512×512 照片，合计 420,023 字节。内容包括宠物、风景、花卉与人像，默认用于模拟打印任务。

这些照片使用 [Unsplash License](https://unsplash.com/license)，不是 CC0。许可允许免费下载、复制、修改和分发，包含商业用途；不得将未明显修改的照片单独出售，也不得汇集照片以复制类似或竞争的图库服务。本项目将照片作为头像纹理整合在虚拟打印应用中。

逐图摄影者、原图页面、精确下载地址和使用说明见 [docs/avatar-licenses.md](docs/avatar-licenses.md)。照片中人物与模拟昵称、随机评分没有身份对应关系，也不代表其参与直播或为本产品提供背书。所有照片随项目本地提供，运行时不请求外部头像服务。

## 项目内原创资源

打印机通过 Three.js 基础组件组合；卡片布局、头像失败时的昵称首字回退图，以及 `public/avatars/avatar-01.svg` 至 `avatar-08.svg` 的既有插画由项目代码绘制。默认照片头像的来源和许可与这些原创资源分开，见上一节。所有示例评分均为随机模拟数据。

## Gorilla WebSocket

Go 后台使用 github.com/gorilla/websocket v1.5.3，采用 BSD-2-Clause 许可。源码与许可：<https://github.com/gorilla/websocket/tree/v1.5.3>。模块校验值记录在 server/go.sum。
