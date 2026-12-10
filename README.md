# 地方志多媒体引文校勘台

面向使用合成资料的社区书稿编校。接收逐版签发的条目、文字段落和素材引文，提供排版可用、备用素材可用和待核查等结果。所有输入为本地文件。

## 输入

- 来件清单的 sources 记录唯一 id 和清单目录内相对路径 file。
- 来件使用 UTF-8。条目标签 article 有 id、revision、received 和 publisher。后续版的 previous 填前版从开标签到闭标签的原始字节 SHA-256。结构错误退回对应文件，其它清单文件仍可受理。
- 段落标签 passage 有 id 和 lang，只含文本，支持 amp、lt、gt、quot、apos 五种预定义实体。
- 自闭合 cite 声明 passage、半开文字坐标 from 和 to、首选 media、可选 alternate，以及半开媒体时间 start 和 stop。文字坐标按 Unicode 码点计数。来件原始范围按字节计数。
- 自闭合 join 把一条声音导读放到相邻两段文字上：passage、from、to 给第一段，then、then-from、then-to 给第二段，media、start、stop、alternate 与 cite 相同。两段须在文中相邻且同语种，第一段取到段末、第二段从段首开始，否则分别记为 not_adjacent、language_mismatch、broken_span。联合导读要求首选与备用录音都全程连续可用才记为 approved；备用缺失或过短分别记为 backup_missing、backup_short。单段 cite 的审核不受影响。
- 素材目录含 book、ownership 和 media。素材登记 id、languages、duration、received、可选 withdrawn 及可用区间 available。窗口允许合并相邻区间。引文需同语种且全程可用。文字声明相互重叠时暂停争议引文。重复来件与冲突正文分别登记。
- 目录可用可选的 stamps 登记段落盖章组，每项含 article、passage、group，按段落唯一。

## 使用

依赖准备好后执行 npm run build，再用 npm run desk -- --help 查看各命令字段。preview 预览，issue 保存不可覆盖的版面审核档，verify 从同一份清单和目录复算。trace 复核具体来件字节，compare 比较两期的条目，explain 展开来件和选材变化。

desk 列出编辑待办和可用引文。bundle 按实际需用素材的 ID 核对文件和可交付容量。同一份素材只占用一次预算。资产清单 assets 每项含 id、file、字节 length、SHA-256 hash。verify-bundle 以同一签发稿和资产清单重算分发清单。

npm test 执行全部测试。npm run acceptance 取合成来件签发两个期次，复验素材选择及原件。

## 排版与巡展

check-pages 校验纸本打样的 panel 和原档中的文章、版次、引文和所选素材。打样文件版本为 gazette-pages/1，带 book、report 摘要及 proofs，每条含 article、revision、passage、from、to、page、panel、medium、checkedAt。对同一签发稿，冲突页、旧版说明和候选素材调换分别登记。

errata 接收 gazette-errata/1 格式的独立纠误通知和编辑复核。只接受与签发档及确切原文相符的通知，不会重写存档。格式字段可在 src/errata.ts 查看。

exhibit 使用已验证的打样和媒体文件规划路线。gazette-exhibit/1 路线计划包含 programme、budget 和 routes。路线包含 id、required、pages 及可选 panels，后者逐项列出 page 和必须实际验证的 panel。先处理必需路线，直到整条路线可办才记占用；已选过的文件不重复收费。issue-exhibit、verify-exhibit 和 compare-exhibits 用于签发、复验和比较路线记录。

## 联合导读

joint 命令读取 gazette-joints/1 收件资料（consents 与 corrections），核对目录摘要与签发档一致后办理联合导读。每条同意声明给出 id、article、revision、passage、then、group、language、start、stop、received，允许跨段覆盖整件。同一盖章组内容完全相同的记录只算一次（完整重复，计入 repeats）；内容不同的记录记为 disputed（真正不同的更正）。授权语种或声音范围与实际不符的声明分别记为 language_mismatch、half_declaration（只覆盖部分实际声音范围的半份声明）或 range_mismatch，均不算明白同意。任一段收到与联合范围重叠的更正时整件暂缓交印（correction_pending，内容冲突时 correction_disputed），另一段已收到的同意仍然保留。只有两组明白同意且备用录音连续覆盖实际声音范围时，整件才明确签出（signed）。未登记盖章组记为 unstamped，媒体未就绪记为 media_pending；对不上任何联合导读的声明与更正分别列入 unknownConsents、misdirectedConsents、unrelatedCorrections。

issue-joint 把办理结果写成不可覆盖的签发档。check-pages 加 --joints 后同时核验联合导读的纸面证明：证明可带 then、thenFrom、thenTo 指认联合导读，联合说明印到自己的面板记为 verified，误贴到原来的单段面板记为 joint_on_single_panel，签发档不属于同一期签发档或字节被改动时拒绝核验。附近同材料的单段独立面板仍按原有规则逐字节复核。
