import type { Request } from "../Router/Request";

export type PolicyClass = new () => Policy<any>;
export type PolicyAction<T extends PolicyClass> = Extract<{
    [K in keyof InstanceType<T>]: InstanceType<T>[K] extends (...args: any[]) => boolean | Promise<boolean> ? K : never
}[keyof InstanceType<T>], string>;

export class AuthorizationError extends Error {
    readonly status = 403;
    readonly statusCode = 403;

    constructor() {
        super("Forbidden");
    }
}

/** Policies are stateless across requests. Only explicitly implemented methods may grant access. */
export abstract class Policy<TRequest extends Request = Request> {
    protected declare readonly requestType: TRequest;

    static async authorize(req: Request, Type: PolicyClass, action: string, ...args: unknown[]) {
        const policy = new Type();
        let proto = Type.prototype;
        while (proto && proto !== Policy.prototype && proto !== Object.prototype) {
            const method = Object.getOwnPropertyDescriptor(proto, action);
            if (method) {
                if (action !== "constructor" && typeof method.value === "function"
                    && await method.value.call(policy, req, ...args) === true) return;
                break;
            }
            proto = Object.getPrototypeOf(proto);
        }
        throw new AuthorizationError();
    }
}
