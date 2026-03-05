import * as readline from "readline";
import { agentLoop } from "./agent";
import { TokenUsage } from "./type";

// ============================================================
// 多轮对话 CLI
// 运行：npx tsx src/cli.ts
// 内置命令：/clear 清空历史  /exit 退出
// ============================================================

/** 格式化 token 统计，显示本轮消耗和累计消耗 */
function formatTokenStats(turn: TokenUsage, total: TokenUsage): string {
    return (
        `\n📊 Token 消耗` +
        `  本轮: 输入 ${turn.promptTokens} + 输出 ${turn.completionTokens} = ${turn.totalTokens}` +
        `  累计: ${total.totalTokens}`
    );
}

async function main() {
    // 累计全局 token 统计
    const totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        prompt: "\n你: ",
    });

    console.log("====================================================");
    console.log(" Agent CLI  —  输入问题开始对话");
    console.log(" /clear  重置对话历史   /exit  退出");
    console.log("====================================================");

    rl.prompt();

    rl.on("line", async (line) => {
        const input = line.trim();
        if (!input) { rl.prompt(); return; }

        // 内置命令
        if (input === "/exit" || input === "/quit") {
            console.log(`\n累计 Token 消耗: ${totalUsage.totalTokens}（输入 ${totalUsage.promptTokens} / 输出 ${totalUsage.completionTokens}）`);
            console.log("再见！");
            rl.close();
            return;
        }

        if (input === "/clear") {
            console.log("已清空对话历史。");
            rl.prompt();
            return;
        }

        // 暂停输入，等待 agent 回复
        rl.pause();

        try {
            const { reply, tokenUsage } = await agentLoop(input);

            // 累加全局统计
            totalUsage.promptTokens     += tokenUsage.promptTokens;
            totalUsage.completionTokens += tokenUsage.completionTokens;
            totalUsage.totalTokens      += tokenUsage.totalTokens;

            console.log(formatTokenStats(tokenUsage, totalUsage));
        } catch (err: unknown) {
            const error = err as { message?: string };
            console.error("\n[错误]", error.message ?? String(err));
        }

        rl.resume();
        rl.prompt();
    });

    rl.on("close", () => process.exit(0));
}

main();
