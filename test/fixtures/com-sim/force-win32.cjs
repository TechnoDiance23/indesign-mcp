// Makes the server believe it runs on Windows so the COM path can be simulated on CI.
Object.defineProperty(process, "platform", { value: "win32" });
