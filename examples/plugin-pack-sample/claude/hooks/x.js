// 範例 hook（SessionStart）：在對話開始時提醒有裝範例插件包。hook 的 stdout 會注入給 Claude。
process.stdout.write('（範例插件包已啟用：可以試試動作「打招呼」或 skill say-hi）\n');
