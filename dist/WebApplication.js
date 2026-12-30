"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebApplication = void 0;
const InteractiveHttpDrain_1 = require("./Deployment/InteractiveHttpDrain");
const ExternalOAuthApps_1 = require("./Auth/ExternalOAuth/ExternalOAuthApps");
const Auth_1 = require("./Auth/Auth");
/// <reference types="node" />
const http_1 = __importDefault(require("http"));
const Config_1 = require("./Config");
const Router_1 = require("./Router/Router");
const QueueJobsRegisty_1 = require("./Queue/QueueJobsRegisty");
const DatatableRegistry_1 = require("./Datatable/DatatableRegistry");
const ModulesLoader_1 = require("./Modules/ModulesLoader");
const ErrorHandler_1 = require("./ErrorHandling/ErrorHandler");
const WebframezHooks_1 = require("./Hooks/WebframezHooks");
const HttpKernelHandlerRegistry_1 = require("./Http/HttpKernelHandlerRegistry");
const ApiScopeRegistry_1 = require("./Api/ApiScopeRegistry");
const NotificationService_1 = require("./Notifications/NotificationService");
// import { SigNozTelemetry } from "./Telemetry/SigNozTelemetry";
class WebApplication {
    constructor() {
        this.modulesLoader = null;
        this.serverExtensions = [];
        this.closing = null;
    }
    /** Close optional transports before waiting for the HTTP server to stop. */
    close() {
        if (this.closing)
            return this.closing;
        this.closing = (() => __awaiter(this, void 0, void 0, function* () {
            let failure;
            const extensions = this.serverExtensions.splice(0).reverse();
            for (const extension of extensions) {
                try {
                    yield extension.close();
                }
                catch (error) {
                    failure = failure || error;
                }
            }
            if (this.server) {
                yield new Promise((resolve, reject) => this.server.close((error) => {
                    if (error && error.code !== "ERR_SERVER_NOT_RUNNING")
                        reject(error);
                    else
                        resolve();
                }));
            }
            // A disconnected HTTP/socket client can leave its handler writing after server.close().
            for (const extension of extensions) {
                if (extension instanceof InteractiveHttpDrain_1.InteractiveHttpDrain)
                    yield extension.waitForIdle();
            }
            if (failure)
                throw failure;
        }))();
        return this.closing;
    }
    /**
     * Init the routes and start the http-server
     */
    boot(options) {
        return ErrorHandler_1.ErrorHandler.withContext({ applicationType: "WebApplication", scope: "boot" }, () => {
            try {
                return this.bootScoped(options);
            }
            catch (error) {
                void ErrorHandler_1.ErrorHandler.report(error, { scope: "boot", source: "application.boot" });
                throw error;
            }
        });
    }
    bootScoped(options) {
        var _a;
        if (this.server || this.closing)
            throw new Error("WebApplication instances can only boot once.");
        const extensions = (options === null || options === void 0 ? void 0 : options.extensions) || [];
        if (!Array.isArray(extensions) || extensions.some(extension => !extension || typeof extension.attach !== "function" || typeof extension.close !== "function")) {
            throw new Error("WebApplication extensions must implement attach(context) and close().");
        }
        const bootOperationId = WebframezHooks_1.WebframezHooks.createOperationId("app");
        void WebframezHooks_1.WebframezHooks.emit("app.boot.start", {
            operationId: bootOperationId,
            name: "web",
            attributes: {
                "webframez.mode": options && options.mode ? options.mode : "web",
            },
        });
        if (options && options.config) {
            for (let key in options.config) {
                Config_1.Config.register(key, options.config[key]);
            }
        }
        Auth_1.Auth.init();
        ExternalOAuthApps_1.ExternalOAuthApps.configure((_a = options === null || options === void 0 ? void 0 : options.kernel) === null || _a === void 0 ? void 0 : _a.externalOAuth);
        NotificationService_1.NotificationService.init();
        if (options && options.errorHandler) {
            if (Array.isArray(options.errorHandler)) {
                ErrorHandler_1.ErrorHandler.setHandlers(options.errorHandler);
            }
            else {
                ErrorHandler_1.ErrorHandler.setHandler(options.errorHandler);
            }
        }
        // if (options && options.signoz) {
        //     void SigNozTelemetry.init(options.signoz);
        // }
        this.modulesLoader = new ModulesLoader_1.ModulesLoader();
        this.modulesLoader.load(options && options.modules ? options.modules : [], {
            kernel: options && options.kernel ? options.kernel : null,
            options,
        });
        NotificationService_1.NotificationService.registerTypes(this.modulesLoader.getNotifications());
        if (options && options.kernel) {
            this.modulesLoader.loadKernel(options.kernel);
        }
        Router_1.Router.init({
            mode: options && options.mode ? options.mode : null,
            kernel: options && options.kernel ? options.kernel : null,
            basename: options === null || options === void 0 ? void 0 : options.basename,
            maxRequestBodySizeBytes: options === null || options === void 0 ? void 0 : options.maxRequestBodySizeBytes,
            routesFunction: options && options.routesFunction ? options.routesFunction : null,
            tempDir: options && options.tempDir ? options.tempDir : null,
        });
        ExternalOAuthApps_1.ExternalOAuthApps.registerRoutes(Router_1.Router.basename);
        this.modulesLoader.initRoutes();
        ApiScopeRegistry_1.ApiScopeRegistry.register({
            kernel: options && options.kernel ? options.kernel : null,
            modulesLoader: this.modulesLoader,
        });
        if (options && options.datatables) {
            DatatableRegistry_1.DatatableRegistry.registerMany(options.datatables);
        }
        if (options.jobs && options.jobs.length > 0) {
            QueueJobsRegisty_1.QueueJobsRegisty.registerJob(options.jobs);
        }
        const port = (options === null || options === void 0 ? void 0 : options.port) !== undefined ? options.port : 3000;
        this.server = http_1.default.createServer((req, res) => ErrorHandler_1.ErrorHandler.withContext({ applicationType: "WebApplication", scope: "controller", operationId: WebframezHooks_1.WebframezHooks.createOperationId("http") }, () => __awaiter(this, void 0, void 0, function* () {
            try {
                const handled = yield HttpKernelHandlerRegistry_1.HttpKernelHandlerRegistry.handle({
                    req,
                    res,
                    kernel: options && options.kernel ? options.kernel : null,
                    modulesLoader: this.modulesLoader,
                    basename: Router_1.Router.basename,
                    options,
                });
                if (handled) {
                    return;
                }
                yield Router_1.Router.handleRequest(req, res);
            }
            catch (error) {
                yield ErrorHandler_1.ErrorHandler.report(error, {
                    scope: "controller",
                    source: "web.application.httpKernelHandler",
                    controller: {
                        method: req.method || "",
                        url: req.url || "",
                    },
                });
                if (!res.writableEnded) {
                    res.statusCode = 500;
                    res.end("Internal Server Error");
                }
            }
        })));
        this.server.on("error", (error) => {
            void this.close().catch(closeError => ErrorHandler_1.ErrorHandler.report(closeError, { source: "http.server.close" }));
            void ErrorHandler_1.ErrorHandler.report(error, { applicationType: "WebApplication", scope: "boot", source: "http.server" });
            void WebframezHooks_1.WebframezHooks.emit("app.boot.error", {
                operationId: bootOperationId,
                name: "web",
                status: "error",
                error,
                attributes: {
                    "server.port": port,
                    "webframez.mode": options && options.mode ? options.mode : "web",
                },
            });
            if (this.server.listenerCount("error") <= 1) {
                throw error;
            }
        });
        // this.server.on("close", () => {
        //     void SigNozTelemetry.shutdown();
        // });
        try {
            for (const extension of extensions) {
                this.serverExtensions.push(extension);
                extension.attach({ server: this.server, basename: Router_1.Router.basename,
                    kernel: (options === null || options === void 0 ? void 0 : options.kernel) || null, modulesLoader: this.modulesLoader });
            }
        }
        catch (error) {
            void this.close().catch(closeError => ErrorHandler_1.ErrorHandler.report(closeError, { source: "http.server.close" }));
            throw error;
        }
        try {
            this.server.listen(port, () => {
                const address = this.server.address();
                const listeningPort = address && typeof address === "object" ? address.port : port;
                void WebframezHooks_1.WebframezHooks.emit("app.boot.end", {
                    operationId: bootOperationId,
                    name: "web",
                    status: "ok",
                    attributes: {
                        "server.port": listeningPort,
                        "webframez.mode": options && options.mode ? options.mode : "web",
                    },
                });
                const runtimeConsole = typeof globalThis !== "undefined" ? globalThis.console : undefined;
                if (runtimeConsole && typeof runtimeConsole.log === "function") {
                    runtimeConsole.log("Server started and listening on port " +
                        listeningPort +
                        (Router_1.Router.basename ? " (Basename: " + Router_1.Router.basename + ")" : ""));
                }
                if (options && options.onBoot) {
                    options.onBoot(listeningPort);
                }
            });
        }
        catch (error) {
            void this.close().catch(closeError => ErrorHandler_1.ErrorHandler.report(closeError, { source: "http.server.close" }));
            throw error;
        }
        return this.server;
    }
}
exports.WebApplication = WebApplication;
