export type WebframezHookOperation =
    | "http.request"
    | "route.handler"
    | "console.command"
    | "queue.job"
    | "queue.worker"
    | "app.boot"
    | "lambda.invoke"
    | "socket.event";

export type WebframezHookPhase = "start" | "end" | "error";
export type WebframezHookEventName = `${WebframezHookOperation}.${WebframezHookPhase}`;
export type WebframezHookAttributeValue = string | number | boolean | null;
export type WebframezHookAttributes = { [key: string]: WebframezHookAttributeValue | undefined };

export type WebframezOperationContext = {
    operationId: string;
    parentOperationId?: string | null;
    operation: WebframezHookOperation;
    phase: WebframezHookPhase;
    name?: string;
    status?: "ok" | "error";
    timestamp: Date;
    attributes?: WebframezHookAttributes;
    error?: unknown;
    request?: unknown;
    response?: unknown;
};

export type WebframezLifecycleEvent<TEventName extends WebframezHookEventName = WebframezHookEventName> = {
    type: TEventName;
    context: WebframezOperationContext;
};

export type WebframezHookHandler<TEventName extends WebframezHookEventName = WebframezHookEventName> = (
    event: WebframezLifecycleEvent<TEventName>
) => void | Promise<void>;

export type WebframezHookPayloadMap = {
    [TEventName in WebframezHookEventName]: WebframezLifecycleEvent<TEventName>;
};

type HandlerStore = {
    [key: string]: Set<WebframezHookHandler<any>> | undefined;
};

let operationCounter = 0;

function parseEventName(eventName: WebframezHookEventName): {
    operation: WebframezHookOperation;
    phase: WebframezHookPhase;
} {
    const lastDotIndex = eventName.lastIndexOf(".");
    return {
        operation: eventName.substring(0, lastDotIndex) as WebframezHookOperation,
        phase: eventName.substring(lastDotIndex + 1) as WebframezHookPhase,
    };
}

function normalizeErrorType(error: unknown) {
    if (!error) {
        return null;
    }

    if (error instanceof Error && error.name) {
        return error.name;
    }

    return typeof error;
}

class WebframezHooksFacade {
    private handlers: HandlerStore = {};

    createOperationId(prefix = "op") {
        operationCounter++;
        return `${prefix}-${Date.now().toString(36)}-${operationCounter.toString(36)}`;
    }

    on<TEventName extends WebframezHookEventName>(
        eventName: TEventName,
        handler: WebframezHookHandler<TEventName>
    ) {
        if (!this.handlers[eventName]) {
            this.handlers[eventName] = new Set();
        }

        this.handlers[eventName]?.add(handler as WebframezHookHandler<any>);
        return () => this.off(eventName, handler);
    }

    off<TEventName extends WebframezHookEventName>(
        eventName: TEventName,
        handler: WebframezHookHandler<TEventName>
    ) {
        this.handlers[eventName]?.delete(handler as WebframezHookHandler<any>);
        return this;
    }

    clear(eventName?: WebframezHookEventName) {
        if (eventName) {
            delete this.handlers[eventName];
            return this;
        }

        this.handlers = {};
        return this;
    }

    hasListeners(eventName: WebframezHookEventName, handler?: WebframezHookHandler<any>) {
        return handler ? this.handlers[eventName]?.has(handler) === true : (this.handlers[eventName]?.size || 0) > 0;
    }

    async emit<TEventName extends WebframezHookEventName>(
        eventName: TEventName,
        context: Omit<Partial<WebframezOperationContext>, "operation" | "phase"> & {
            operationId: string;
        }
    ) {
        const pending = this.dispatch(eventName, context);
        if (pending) await pending;
    }

    /** Internal router fast path. Public emit always returns a Promise. */
    dispatch<TEventName extends WebframezHookEventName>(
        eventName: TEventName,
        context: Omit<Partial<WebframezOperationContext>, "operation" | "phase"> & {
            operationId: string;
        }
    ): void | Promise<void> {
        const handlers = this.handlers[eventName];
        if (!handlers || handlers.size < 1) {
            return;
        }

        const parsed = parseEventName(eventName);
        const attributes: WebframezHookAttributes = {
            ...(context.attributes || {}),
        };

        if (context.error && attributes["error.type"] === undefined) {
            attributes["error.type"] = normalizeErrorType(context.error);
        }

        const event: WebframezLifecycleEvent<TEventName> = {
            type: eventName,
            context: {
                ...context,
                operation: parsed.operation,
                phase: parsed.phase,
                timestamp: context.timestamp || new Date(),
                attributes,
            },
        };

        // Snapshot membership so callbacks may safely subscribe or unsubscribe.
        const snapshot = Array.from(handlers);
        for (let index = 0; index < snapshot.length; index++) {
            try {
                const handler = snapshot[index];
                const result = handler(event);
                if (result && typeof result.then === "function") {
                    return this.resume(result, snapshot, index + 1, event);
                }
            } catch (error) {
                console.error("[webframez:hooks] Handler failed:", error);
            }
        }
    }

    private async resume(pending: Promise<void>, handlers: WebframezHookHandler<any>[], index: number, event: WebframezLifecycleEvent) {
        try {
            await pending;
        } catch (error) {
            console.error("[webframez:hooks] Handler failed:", error);
        }

        for (; index < handlers.length; index++) {
            try {
                const handler = handlers[index];
                const result = handler(event);
                if (result && typeof result.then === "function") await result;
            } catch (error) {
                console.error("[webframez:hooks] Handler failed:", error);
            }
        }
    }
}

export const WebframezHooks = new WebframezHooksFacade();
