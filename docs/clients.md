# Connect an MCP client

Choose **Streamable HTTP** and use `http://127.0.0.1:3000/mcp` locally. For public servers replace the origin with your HTTPS domain. Protected servers require `Authorization: Bearer <token>`. Store a regular user token in the client's secret store. Keep the signing key on the server.

## Codex

Add this entry to the appropriate Codex `config.toml`. For protected servers set `MCP_TOKEN` in the client environment and uncomment the last line.

```toml
[mcp_servers.media]
url = "http://127.0.0.1:3000/mcp"
# bearer_token_env_var = "MCP_TOKEN"
```

[Codex MCP guide](https://developers.openai.com/codex/mcp/)

## Claude Code

For an unprotected local server run the following command.

```sh
claude mcp add --transport http media http://127.0.0.1:3000/mcp
```

For a protected server configure the authorization header using the client's [HTTP server settings](https://code.claude.com/docs/en/mcp). Avoid inline secrets in shell history.

## VS Code

Merge the entry into `.vscode/mcp.json` or your user MCP configuration. Remove `headers` for an unprotected local server. Set the environment variable before starting VS Code.

```json
{
  "servers": {
    "media": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer ${env:MCP_TOKEN}" }
    }
  }
}
```

[VS Code MCP guide](https://code.visualstudio.com/docs/copilot/customization/mcp-servers)

## Verify the connection

Reload the client, list tools, and call `list-downloads` with `{"limit":1}`. A successful empty list is valid. If the client runs in a container or cloud environment, its loopback address refers to that environment. Use an approved reachable origin.

The endpoint supports MCP 2026-07-28 and 2025 sessions. Legacy clients can use `GET /sse` and `POST /messages` when `LEGACY_SSE=true`.
