import { exec } from "child_process";
import { promisify } from "util";
import assert from "node:assert";
import { OllamaMessage, OllamaTool, OllamaResponse, AgentResult, ChatResult, TokenUsage } from "./type";
import { agentLoop } from "./agent"
import config from "./config.json";

const execAsync = promisify(exec);

const { baseUrl: OLLAMA_BASE_URL, model: MODEL } = config.model;

// ---- 工具执行器 ---------------------------------------------

/**
 * 根据模型返回的 tool_call 调用对应的本地函数。
 * agentLoopFn 以回调方式传入，避免与 agent.ts 形成循环依赖。
 */
export async function executeTool(
    name: string,
    args: Record<string, unknown>,
): Promise<string> {
    console.log(`\n[工具调用] ${name}`, args);

    switch (name) {
        case "run_command": {
            const command = String(args.command ?? "");
            // 简单安全过滤：拒绝高危命令
            const blocked = ["rm", "sudo", "chmod", "chown", "mkfs", "dd"];
            const firstToken = command.trim().split(/\s+/)[0];
            if (blocked.includes(firstToken)) {
                return `[拒绝] 命令 "${firstToken}" 被安全策略禁止。`;
            }
            try {
                const { stdout, stderr } = await execAsync(command, { timeout: 5000 });
                return stdout || stderr || "(无输出)";
            } catch (err: unknown) {
                const error = err as { message?: string };
                return `[错误] ${error.message ?? String(err)}`;
            }
        }
        case "runAgent": {
            const prompt = String(args.prompt ?? "");
            const index = Number(args.index ?? 1);
            assert(prompt, "必须存在参数 prompt");
            const result = await agentLoop(prompt, index + 1);
            return result.reply;
        }

        case "callModel": {
            const rawMessages = (args.messages as Array<{ role: string; content: string }>) ?? [];
            const messages: OllamaMessage[] = rawMessages.map((m) => ({
                role: m.role as OllamaMessage["role"],
                content: m.content,
            }));
            const data = await chatWithOllama(messages, false)
            return data.message.content ?? "";
        }

        default:
            return `[错误] 未知工具: ${name}`;
    }
}

/**
 * 调用 Ollama /api/chat 接口（非流式），返回消息及 token 消耗
 */
export async function chatWithOllama(
    messages: OllamaMessage[],
    withTools = true
): Promise<ChatResult> {
    // 转为 Buffer：undici 会用 buffer.byteLength 设置 Content-Length，
    // 避免中文字符导致字符数 ≠ 字节数，从而 JSON 被截断
    const bodyBuffer = Buffer.from(JSON.stringify({
        model: MODEL,
        messages,
        tools: withTools ? TOOLS : undefined,
        think: !withTools,   // 关闭 Qwen3 thinking 模式，防止 tool_call 混入 <think> 块
        stream: false,
    }), "utf8");

    // 偶发 5xx 时自动重试（最多 3 次，间隔 1s）
    let response: Response | undefined;
    for (let attempt = 1; attempt <= 3; attempt++) {
        response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: bodyBuffer,
        });
        if (response.ok || response.status < 500) break;
        const errText = await response.text();
        if (attempt === 3) throw new Error(`Ollama 请求失败 [${response.status}]: ${errText}`);
        console.warn(`[重试 ${attempt}/3] Ollama ${response.status}，1 秒后重试...`);
        await new Promise(r => setTimeout(r, 1000));
    }

    const data = (await response!.json()) as OllamaResponse;
    const usage: TokenUsage = {
        promptTokens: data.prompt_eval_count ?? 0,
        completionTokens: data.eval_count ?? 0,
        totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
    };
    return { message: data.message, usage };
}



// ---- 工具定义 -----------------------------------------------

/** 可供模型调用的工具列表 */
export const TOOLS: OllamaTool[] = [
    {
        type: "function",
        function: {
            name: "run_command",
            description:
                "在本机 Shell 中执行一条命令并返回输出。仅用于无副作用的查询命令，如 ls、pwd、date、echo 等。禁止使用 rm, sudo, chmod, chown, mkfs, dd。",
            parameters: {
                type: "object",
                properties: {
                    command: {
                        type: "string",
                        description: "要执行的 Shell 命令",
                    },
                },
                required: ["command"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "runAgent",
            description: "启动一个新的 agent 执行任务。如果有独立的任务时使用新的 Agent 实例可以隔离上下文，防止 Context 爆炸，不过必须给出明确的任务目标",
            parameters: {
                type: "object",
                properties: {
                    prompt: {
                        type: "string",
                        description: "明确任务目标",
                    },
                    index: {
                        type: "integer",
                        description: "level",
                    },
                },
                required: ["prompt", "index"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "callModel",
            description: "直接调用 LLM，传入自定义消息列表，返回模型的单轮回复。适合需要独立问询模型的场景。比如 plan 模式。必须提供有价值的提示词参数",
            parameters: {
                type: "object",
                properties: {
                    messages: {
                        type: "array",
                        description: "对话消息列表，每条消息包含 role（system/user/assistant）和 content（文本内容）",
                        items: {
                            type: "object",
                            properties: {
                                role: { type: "string", description: "消息角色：system / user / assistant" },
                                content: { type: "string", description: "消息内容" },
                            },
                        },
                    },
                },
                required: ["messages"],
            },
        },
    },
];

