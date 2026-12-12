# 卡片收藏队列

已安装pinterest_queue，所有网站操作仍通过Harness专用后台Playwright页面UI，不调用隐藏Pinterest接口。

1. 主代理规划、记录原startedAt，建好图版/分区后调用begin：jobId、实际boardUrl、精确boardName、可选section和startedAt。begin一次取得queueId，内部快速读取目标已有图片去重。
2. 三个代理各用同一queueId调用search(query)，获得独立sourceId、可见候选、联系表/截图文件。用read_image看图，只有视觉合格的候选才enqueue(items:[{pinId,reviewed:true,reason}])。sourceId可搭配scroll:true取下一屏，不需重开页。代理严禁drain/finish/close。
3. 主代理不停调用drain(queueId,limit:3或5)，处理已审图的队列。每批返回verified/alreadySaved/unverified/skipped和耗时。只把verified当本轮保存反馈，已有数量不冒充新增；跨轮去重依赖begin可见图版范围，baseline.scope说明覆盖范围。
4. finish返回分区网址、页面文字与一张预览路径；用实际页面数核对后art_toolbox report，再close。队列内存丢失或插件重载不可盲目重放，先重新读图版去重。

时间约束由工具实现：begin固定原startedAt+600秒；最后120秒不新搜，最后30秒不新保存。搜索联系表/截图是临时工作产物，最终只交一张图版预览。工具不会代替视觉判断。

共享queueId允许搜索/入队，但只有begin调用者能收藏、预览和关闭；所有收藏串行执行。工具为每个source创建明确window.name的局部页，不依赖全局当前页或tab索引。网页大批量收藏尚未验证，不改用隐藏API或伪造DOM。

同一个source在有待保存卡片时暂停滚动，等主代理drain该批后再取下一屏；其他source可继续。基线是有界读取，目标分区优先、每页4屏、最多6分区和约30秒预算，不承诺大型图版全量去重。
