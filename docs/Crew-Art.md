# Pasa 成员头像

[English](en/Crew-Art.md) · **简体中文**

跳跳（Skippy）是白胸虎斑，卷卷（Rollie）是圆脸蓝猫，躺躺（Snoozy）是浅杏和灰蓝相间的三花。每只猫都有九套复古像素风的全身造型。Pasa（PA）、影子和每位 Worker 都可以独立选择这 27 个头像中的任意一个。

## 给成员换装

1. 在 **Pasa Club** 的成员列表中，点 Pasa、影子或某位 Worker 的头像进入设置。
2. 选 **小猫** 和 **主题**，查看预览。换猫时保留主题，换主题时保留猫。
3. Pasa 和影子点 **保存设置**，Worker 点 **保存更改**。回到 **运行概览** 查看新形象。单独换头像立即生效，无需重载。成员 ID、会话和任务历史都不变。

也可以直接告诉 PA 想给谁换哪套造型。下表列出常见请求和对应的[管理动作](M2.md#在对话中管理)。审阅搭档是通过[推荐配置](Setup.md)创建的 Worker。

| 你可以说 | PA 提交的动作 |
| --- | --- |
| 给 Pasa 换成跳跳的忍者头像 | `{"op":"configure","target":"pa","changes":{"avatar":"ninja_skippy"}}` |
| 给影子换成卷卷的星航员头像 | `{"op":"configure","target":"shadow","changes":{"avatar":"nova"}}` |
| 给审阅搭档换成躺躺的工程师头像 | `{"op":"configure","target":"worker:reviewer","changes":{"avatar":"panda"}}` |

## 头像设置值

设置中的 `pa.avatar`、`shadow.avatar` 和 `workers[].avatar` 都是可选字段，均支持下表中的 27 个 ID。查表时先找主题所在行，再找猫所在列。旧配置无需迁移。

| 主题 | 跳跳 | 卷卷 | 躺躺 |
| --- | --- | --- | --- |
| 星航员 | `orbit` | `nova` | `jelly` |
| 夜行者 | `mage` | `shade` | `owl` |
| 新芽 | `frog` | `bee` | `sprout` |
| 探险家 | `scout` | `shark` | `phoenix` |
| 工程师 | `builder` | `pixel` | `panda` |
| 星邮员 | `fox` | `crab` | `bunny` |
| 忍者 | `ninja_skippy` | `ninja_rollie` | `ninja_snoozy` |
| 研究员 | `researcher_skippy` | `researcher_rollie` | `researcher_snoozy` |
| 学生 | `student_skippy` | `student_rollie` | `student_snoozy` |

Pasa 默认使用新芽跳跳（`frog`），影子使用夜行者卷卷（`shade`），通用助手使用新芽躺躺（`sprout`）。

## 本地图集

内置 imagegen 参考三只猫的太空手办和像素头像选稿，保留各自的毛色和眼形，为每种组合设计不同的动作和表情。比如同为工程师，跳跳在拧螺母，卷卷抱着齿轮扶正头盔，躺躺举起螺丝刀庆祝。控制台只从本机加载三张透明 PNG 图集。原始选稿不随程序分发。

- [crew.png](../packages/channel-web/public/crew.png) 按 3 列 2 行排列，逐行依次为 `orbit`、`shade`、`sprout`、`fox`、`pixel`、`scout`。
- [crew-plus.png](../packages/channel-web/public/crew-plus.png) 按 4 列 3 行排列，逐行依次为 `bunny`、`bee`、`panda`、`shark`、`crab`、`mage`、`jelly`、`frog`、`phoenix`、`owl`、`builder`、`nova`。
- [crew-extra.png](../packages/channel-web/public/crew-extra.png) 按 3 列 3 行排列，从上到下是忍者、研究员和学生，每行从左到右是跳跳、卷卷和躺躺。
