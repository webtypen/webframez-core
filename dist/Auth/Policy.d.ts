import type { Request } from "../Router/Request";
export type PolicyClass = new () => Policy<any>;
export type PolicyAction<T extends PolicyClass> = Extract<{
    [K in keyof InstanceType<T>]: InstanceType<T>[K] extends (...args: any[]) => boolean | Promise<boolean> ? K : never;
}[keyof InstanceType<T>], string>;
export declare class AuthorizationError extends Error {
    readonly status = 403;
    readonly statusCode = 403;
    constructor();
}
/** Policies are stateless across requests. Only explicitly implemented methods may grant access. */
export declare abstract class Policy<TRequest extends Request = Request> {
    protected readonly requestType: TRequest;
    static authorize(req: Request, Type: PolicyClass, action: string, ...args: unknown[]): Promise<void>;
}
