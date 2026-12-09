import { ExternalOAuthApps } from "./Auth/ExternalOAuth/ExternalOAuthApps";
import { Auth } from "./Auth/Auth";
import { Config } from "./Config";
import { DatatableRegistry } from "./Datatable/DatatableRegistry";
import { QueueJobsRegisty } from "./Queue/QueueJobsRegisty";
import { Router } from "./Router/Router";
import { ErrorHandler } from "./ErrorHandling/ErrorHandler";
import { WebframezHooks } from "./Hooks/WebframezHooks";

export class LambdaApplication {
    /**
     * Init the routes and handle the request
     */
    boot(event: any, context: any, options?: any) {
        return ErrorHandler.withContext({ applicationType: "LambdaApplication", scope: "boot" }, () => {
            try { return this.bootScoped(event, context, options); }
            catch (error) { void ErrorHandler.report(error, { source: "lambda.boot" }); throw error; }
        });
    }

    private bootScoped(event: any, context: any, options?: any) {
        const operationId = WebframezHooks.createOperationId("lambda");
        void WebframezHooks.emit("lambda.invoke.start", {
            operationId,
            name: "aws-lambda",
            attributes: {
                "faas.trigger": "http",
                "webframez.mode": "aws-lambda",
            },
        });

        if (options && options.config) {
            for (let key in options.config) {
                Config.register(key, options.config[key]);
            }
        }

        Auth.init();
        ExternalOAuthApps.configure(options?.kernel?.externalOAuth);

        if (options && options.errorHandler) {
            if (Array.isArray(options.errorHandler)) {
                ErrorHandler.setHandlers(options.errorHandler);
            } else {
                ErrorHandler.setHandler(options.errorHandler);
            }
        }

        Router.init({
            mode: "aws-lambda",
            kernel: options && options.kernel ? options.kernel : null,
            basename: options?.basename,
            routesFunction: options && options.routesFunction ? options.routesFunction : null,
            tempDir: options && options.tempDir ? options.tempDir : null,
        });

        ExternalOAuthApps.registerRoutes(Router.basename);
        if (options && options.datatables) {
            DatatableRegistry.registerMany(options.datatables);
        }

        if (options.jobs && options.jobs.length > 0) {
            QueueJobsRegisty.registerJob(options.jobs);
        }

        return Promise.resolve(Router.handleRequest(null, null, { event: event }))
            .then((result) => {
                void WebframezHooks.emit("lambda.invoke.end", {
                    operationId,
                    name: "aws-lambda",
                    status: "ok",
                    attributes: {
                        "faas.trigger": "http",
                        "webframez.mode": "aws-lambda",
                    },
                });
                return result;
            })
            .catch(async (error) => {
                await ErrorHandler.report(error, { scope: "controller", source: "lambda.invoke" });
                void WebframezHooks.emit("lambda.invoke.error", {
                    operationId,
                    name: "aws-lambda",
                    status: "error",
                    error,
                    attributes: {
                        "faas.trigger": "http",
                        "webframez.mode": "aws-lambda",
                    },
                });
                throw error;
            });
    }
}
