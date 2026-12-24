# InfraHQ for VS Code

Shows how the last deployment of your project ended in the status bar, deploys it, and opens an SSH session to a server in the terminal.

1. Set `infrahq.url` to the address of your InfraHQ.
2. Run **InfraHQ: Set API Token** and paste a token from Settings. It is kept in the editor's secret storage.
3. Set `infrahq.project` to the project's slug in the workspace settings.

## Building

```bash
bun run build
```
