# Sequential API requests in one CLI process

Supply-chain setup spends time starting Node for each HTTP call. Keep the single-call interface and reuse one resolved context for a JSON Lines stream. Restrict the stream to platform API paths, method and literal data. Use rawCall for authentication, TLS, dry-run, retries and request deadlines. A response must be readable before stdin closes because later writes depend on earlier IDs. Do not execute arbitrary CLI commands or read files specified by a line.
