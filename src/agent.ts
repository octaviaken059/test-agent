import { OllamaMessage, TokenUsage, AgentResult } from "./type";
import { chatWithOllama, executeTool } from "./tools";

// ============================================================
// Pipeline Agent Loop
// 将工作流拆分为 8 个步骤，每步是独立的 Agent 节点
// ============================================================

/** 在各步骤之间流转的上下文 */
interface PipelineContext {
    userQuestion: string;
    currentTime: string;        // step0 输出
    intent: string;             // step1 输出
    resources: string;          // step2 输出
    toolsReady: string;         // step3 输出
    executionPlan: string;      // step4 输出
    executionResults: string[]; // step5-6 累积输出
    reflection: string;         // step7 输出
}

// ---- 内部工具函数 -------------------------------------------

/** 累加 token 消耗到全局计数器 */
function addUsage(total: TokenUsage, delta: TokenUsage) {
    total.promptTokens += delta.promptTokens;
    total.completionTokens += delta.completionTokens;
    total.totalTokens += delta.totalTokens;
}

/**
 * 纯推理节点：单次 LLM 调用，不携带工具。
 * systemPrompt 聚焦于该步骤职责，userContent 是当前上下文摘要。
 */
async function callLLM(
    stepName: string,
    systemPrompt: string,
    userContent: string,
    total: TokenUsage,
): Promise<string> {
    console.log(`\n[${stepName}] 推理中...`);
    const messages: OllamaMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
    ];
    const { message, usage } = await chatWithOllama(messages, false);
    addUsage(total, usage);
    return message.content ?? "";
}

/**
 * 工具执行节点：带工具的 mini agent loop，最多 maxRounds 轮。
 * 用于需要主动调用工具的步骤（step3 准备工具、step5-6 执行计划）。
 */
async function runMiniLoop(
    stepName: string,
    systemPrompt: string,
    userContent: string,
    total: TokenUsage,
    maxRounds = 6,
): Promise<string> {
    console.log(`\n[${stepName}] 启动工具执行...`);
    const messages: OllamaMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
    ];

    for (let round = 1; round <= maxRounds; round++) {
        const { message: assistantMsg, usage } = await chatWithOllama(messages, true);
        assistantMsg.content = assistantMsg.content ?? "";
        messages.push(assistantMsg);
        addUsage(total, usage);

        const toolCalls = assistantMsg.tool_calls;
        if (!toolCalls || toolCalls.length === 0) {
            // 没有工具调用，节点已完成
            return assistantMsg.content;
        }

        for (const tc of toolCalls) {
            const result = await executeTool(tc.function.name, tc.function.arguments ?? {});
            console.log(`  [${stepName}] 工具结果: ${result.slice(0, 200)}`);
            messages.push({ role: "tool", content: result });
        }
    }
    return "[超出最大轮数]";
}

// ---- 8 个步骤节点 -------------------------------------------

async function step0_getTime(_total: TokenUsage): Promise<string> {
    // 直接调用工具，不走 LLM
    const time = new Date().toISOString();
    console.log(`\n[Step0] 当前时间: ${time}`);
    return time;
}

async function step1_clarifyIntent(ctx: Pick<PipelineContext, "userQuestion" | "currentTime">, total: TokenUsage): Promise<string> {
    return callLLM(
        "Step1-意图解析",
        "你是一个需求分析专家。请分析用户问题，输出：1) 用户的核心目标；2) 已知信息；3) 缺失信息。用简体中文，简洁输出。",
        `当前时间：${ctx.currentTime}\n用户问题：${ctx.userQuestion}`,
        total,
    );
}

async function step2_collectResources(ctx: Pick<PipelineContext, "userQuestion" | "intent">, total: TokenUsage): Promise<string> {
    return callLLM(
        "Step2-资源梳理",
        "你是一个资源规划专家。根据用户意图，列出解决该问题需要的工具、软件、数据或权限。用简体中文，简洁列举。",
        `用户意图：${ctx.intent}\n原始问题：${ctx.userQuestion}`,
        total,
    );
}

async function step3_prepareTools(ctx: Pick<PipelineContext, "userQuestion" | "intent" | "resources">, total: TokenUsage): Promise<string> {
    return runMiniLoop(
        "Step3-工具准备",
        "你是一个工具准备专家。检查所需资源是否可用，若不可用则用 run_command 安装或创建（写脚本等）。完成后总结准备结果。用简体中文输出。",
        `需要的资源：${ctx.resources}\n用户意图：${ctx.intent}`,
        total,
    );
}

async function step4_makePlan(ctx: Pick<PipelineContext, "userQuestion" | "intent" | "toolsReady" | "executionResults">, total: TokenUsage): Promise<string> {
    const retry = ctx.executionResults.length > 0
        ? `\n之前执行结果（需改进）：\n${ctx.executionResults.join("\n")}`
        : "";
    return callLLM(
        "Step4-制定计划",
        "你是一个执行规划专家。根据用户意图和可用工具，制定分步执行计划，每步是一条可操作的指令。用简体中文，编号列出。",
        `用户意图：${ctx.intent}\n工具准备结果：${ctx.toolsReady}${retry}`,
        total,
    );
}

async function step56_execute(ctx: Pick<PipelineContext, "userQuestion" | "intent" | "executionPlan">, total: TokenUsage): Promise<string> {
    return runMiniLoop(
        "Step5/6-执行计划",
        "你是一个执行专家。严格按照计划逐步执行，每次只做一件事，调用工具获取真实结果。不要猜测结果，必须通过工具验证。最终汇总执行结果。用简体中文输出。",
        `执行计划：\n${ctx.executionPlan}\n\n原始问题：${ctx.userQuestion}`,
        total,
    );
}

async function step7_reflect(ctx: Pick<PipelineContext, "userQuestion" | "intent" | "executionResults">, total: TokenUsage): Promise<string> {
    return callLLM(
        "Step7-反思",
        `你是一个质量审查专家。评估执行结果是否满足用户意图。
输出格式（必须严格遵守）：
STATUS: DONE   ← 如果结果满足需求
STATUS: RETRY  ← 如果结果不满足，需要改进
REASON: <一句话说明原因>`,
        `用户意图：${ctx.intent}\n执行结果：\n${ctx.executionResults.join("\n---\n")}`,
        total,
    );
}

async function step8_deliver(ctx: PipelineContext, total: TokenUsage): Promise<string> {
    return callLLM(
        "Step8-交付结果",
        "你是一个技术写作专家。将执行结果整理成清晰、完整的回答，直接回答用户的问题。用简体中文，结构清晰。",
        `原始问题：${ctx.userQuestion}
执行结果：
${ctx.executionResults.join("\n---\n")}`,
        total,
    );
}

// ---- Pipeline 主函数 ----------------------------------------

/**
 * Pipeline Agent Loop
 * 按照 step0→1→2→3→4→[5/6→7 retry loop]→8 的顺序执行，
 * 每步是独立的 Agent 节点，上下文在节点间流转。
 */
export async function agentLoop(userQuestion: string, index = 1): Promise<AgentResult> {
    console.log("=".repeat(60));
    console.log(`[Pipeline] 开始处理 (index=${index}): ${userQuestion}`);
    console.log("=".repeat(60));

    const total: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const ctx: PipelineContext = {
        userQuestion,
        currentTime: "",
        intent: "",
        resources: "",
        toolsReady: "",
        executionPlan: "",
        executionResults: [],
        reflection: "",
    };

    // Step 0: 获取当前时间
    ctx.currentTime = await step0_getTime(total);

    // Step 1: 解析意图
    ctx.intent = await step1_clarifyIntent(ctx, total);
    console.log("[Step1 输出]", ctx.intent.slice(0, 200));

    // Step 2: 梳理所需资源
    ctx.resources = await step2_collectResources(ctx, total);
    console.log("[Step2 输出]", ctx.resources.slice(0, 200));

    // Step 3: 准备工具（可能写脚本/安装依赖）
    ctx.toolsReady = await step3_prepareTools(ctx, total);
    console.log("[Step3 输出]", ctx.toolsReady.slice(0, 200));

    // Steps 4→5/6→7 的 retry loop（最多 3 次）
    const MAX_RETRY = 3;
    for (let attempt = 1; attempt <= MAX_RETRY; attempt++) {
        console.log(`\n[Retry Loop] 第 ${attempt}/${MAX_RETRY} 次尝试`);

        // Step 4: 制定执行计划（首次或根据反思修订）
        ctx.executionPlan = await step4_makePlan(ctx, total);
        console.log("[Step4 输出]", ctx.executionPlan.slice(0, 200));

        // Step 5-6: 执行计划并读取工具输出
        const execResult = await step56_execute(ctx, total);
        ctx.executionResults.push(`[第${attempt}次] ${execResult}`);
        console.log("[Step5/6 输出]", execResult.slice(0, 200));

        // Step 7: 反思结果，决定是否重试
        ctx.reflection = await step7_reflect(ctx, total);
        console.log("[Step7 反思]", ctx.reflection);

        if (ctx.reflection.includes("STATUS: DONE")) break;
        if (attempt === MAX_RETRY) console.warn("[Pipeline] 已达最大重试次数，继续交付");
    }

    // Step 8: 整理交付最终答案
    const finalAnswer = await step8_deliver(ctx, total);

    console.log("\n" + "=".repeat(60));
    console.log("最终回答:");
    console.log(finalAnswer);
    console.log("=".repeat(60));

    return { reply: finalAnswer, tokenUsage: total };
}

// ---- 入口：测试问题 -----------------------------------------

async function main() {
    await agentLoop("如果想要互联网搜索功能，你依靠现有能力，如何去做？");
}

// main().catch(console.error);
