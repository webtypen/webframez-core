import type { ExternalOAuthConfig } from "./Auth/ExternalOAuth/ExternalOAuthTypes";
import { KernelAiRegistrations } from "./Ai/AiTypes";
import { KernelMcpRegistrations } from "./Mcp/McpTypes";
export declare class BaseKernelConsole {
    static externalOAuth?: ExternalOAuthConfig;
    static commands: any;
    static mcp?: KernelMcpRegistrations;
    static ai?: KernelAiRegistrations;
}
