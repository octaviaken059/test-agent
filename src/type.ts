// ---- 类型定义 -----------------------------------------------

// 单条属性描述（支持普通字段和数组字段）
export interface OllamaToolProperty {
    type: string;
    description: string;
    // 数组类型时描述元素结构
    items?: {
        type: string;
        properties?: Record<string, { type: string; description: string }>;
    };
}

export interface OllamaTool {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: {
            type: "object";
            properties: Record<string, OllamaToolProperty>;
            required: string[];
        };
    };
}

export interface OllamaMessage {
    role: "system" | "user" | "assistant" | "tool";
    content: string | null;  // 模型触发工具调用时 Ollama 实际返回 null
    tool_calls?: OllamaToolCall[];
}

export interface OllamaToolCall {
    id?: string;
    type?: "function";
    function: {
        name: string;
        arguments: Record<string, unknown>;
    };
}

export interface OllamaResponse {
    message: OllamaMessage;
    done: boolean;
    // Ollama 返回的 token 统计字段
    prompt_eval_count?: number;   // 输入 token 数
    eval_count?: number;          // 输出 token 数
}

/** 单次模型调用的 token 消耗 */
export interface TokenUsage {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
}

/** agentLoop 的返回值 */
export interface AgentResult {
    reply: string;
    tokenUsage: TokenUsage;
}



// ---- Ollama API 封装 ----------------------------------------

/** chatWithOllama 的返回值，含消息体和 token 统计 */
export interface ChatResult {
    message: OllamaMessage;
    usage: TokenUsage;
}