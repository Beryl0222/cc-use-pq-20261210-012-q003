# 地方志多媒体引文校勘台

面向使用合成资料的社区书稿编校。接收逐版签发的条目、文字段落和素材引文，提供排版可用、备用素材可用和待核查等结果。所有输入为本地文件。

## 输入

- 来件清单的 sources 记录唯一 id 和清单目录内相对路径 file。
- 来件使用 UTF-8。条目标签 article 有 id、revision、received 和 publisher。后续版的 previous 填前版从开标签到闭标签的原始字节 SHA-256。结构错误退回对应文件，其它清单文件仍可受理。
- 段落标签 passage 有 id 和 lang，只含文本，支持 amp、lt、gt、quot、apos 五种预定义实体。
- 自闭合 cite 声明 passage、半开文字坐标 from 和 to、首选 media、可选 alternate，以及半开媒体时间 start 和 stop。文字坐标按 Unicode 码点计数。来件原始范围按字节计数。
- 素材目录含 book、ownership 和 media。素材登记 id、languages、duration、received、可选 withdrawn 及可用区间 available。窗口允许合并相邻区间。引文需同语种且全程可用。文字声明相互重叠时暂停争议引文。重复来件与冲突正文分别登记。

## 使用

依赖准备好后执行 npm run build，再用 npm run desk -- --help 查看各命令字段。preview 预览，issue 保存不可覆盖的版面审核档，verify 从同一份清单和目录复算。trace 复核具体来件字节，compare 比较两期的条目，explain 展开来件和选材变化。

desk 列出编辑待办和可用引文。bundle 按实际需用素材的 ID 核对文件和可交付容量。同一份素材只占用一次预算。资产清单 assets 每项含 id、file、字节 length、SHA-256 hash。verify-bundle 以同一签发稿和资产清单重算分发清单。

npm test 执行全部测试。npm run acceptance 取合成来件签发两个期次，复验素材选择及原件。

## 排版与巡展

check-pages 校验纸本打样的 panel 和原档中的文章、版次、引文和所选素材。打样文件版本为 gazette-pages/1，带 book、report 摘要及 proofs，每条含 article、revision、passage、from、to、page、panel、medium、checkedAt。对同一签发稿，冲突页、旧版说明和候选素材调换分别登记。

errata 接收 gazette-errata/1 格式的独立纠误通知和编辑复核。只接受与签发档及确切原文相符的通知，不会重写存档。格式字段可在 src/errata.ts 查看。

exhibit 使用已验证的打样和媒体文件规划路线。gazette-exhibit/1 路线计划包含 programme、budget 和 routes。路线包含 id、required、pages 及可选 panels，后者逐项列出 page 和必须实际验证的 panel。先处理必需路线，直到整条路线可办才记占用；已选过的文件不重复收费。issue-exhibit、verify-exhibit 和 compare-exhibits 用于签发、复验和比较路线记录。

## 联合导读

joint-desk 处理把同一条声音导读放到相邻两段文字上的申请。gazette-joint/1 收件包含 groups（每组 id、article 及其盖章的 passages）、requests（相邻两段 first/second、language、首选 medium、半开声音范围 start/stop、received）、authorizations（按组给出的明白同意，须锁定同一 language 和实际 start/stop）以及 recordings（备用录音登记）。单段导读仍走 preview/issue/desk 的原流程，互不影响。

收件允许跨块：同一申请 id 的首份声明记 new，逐字节相同的重复记 repeat，内容变化的后来件记 corrected 并把旧版标 superseded；授权和录音同样区分 new/repeat。更正只改素材而语种与声音范围不变时，先署过且仍指向同一语种、同一范围的组继续有效；范围或语种变化则相关组须重新会签。只有两段都拿到对应组的同意、首选与一条备用录音在该语种下对整个范围连续可用时，申请才为 signed；仅有第一段核准不能签出整件。issue-joint 保存不可覆盖的 gazette-joint-record/1 纸面签发档，verify-joint 以同一签发稿、素材目录和收件包重算。

check-joint-pages 校验 gazette-joint-pages/1 联合打样（request、page、panel、medium、spare、checkedAt）。联合说明印在自己的面板上记 joint_verified；误贴到原单段面板（与 gazette-pages/1 中已验证的 panel 同名）记 joint_panel_reused；另有签发前打样、未知申请、素材不符等代码。附近同材料的独立单段面板仍由 check-pages 独立逐字节复核，两条面板流互不代签。

