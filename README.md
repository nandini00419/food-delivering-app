# Twiggy Genie

Food ordering chat for the Twiggy menu. The web app talks to an Express API. The API stores restaurants, dishes, carts, orders, and chat history in SQLite, and uses Groq plus an in-process MCP server to search food, edit the cart, and place orders.

The database that ships with this project is:

- `server/storage/twiggy.db`
- `server/storage/twiggy.db-wal`
- `server/storage/twiggy.db-shm`

Keep those three files together. The server opens `server/storage/twiggy.db` on startup. If the catalog tables are empty, it seeds them from `data/restaurants.json` and `data/dishes.json`. Your current file already has the catalog, so a normal start does not rebuild it.

## What you need

- Node.js 22.13 or newer (the server uses `node:sqlite` extension loading)
- A Groq API key for AI chat and MCP tool calling

## First-time setup

Configure the single `.env` file in the project root. Set `GROQ_API_KEY` there and restart the backend after changing it. The default chat model is `openai/gpt-oss-20b`; set `GROQ_MODEL` to another model enabled for your Groq account if needed. Leave `DB_PATH=./storage/twiggy.db` so the server uses the database above.

Chat generation and MCP tool calling use Groq. Food retrieval uses local SQL/text search; no embedding provider or embedding API is used.

Install dependencies once:

```powershell
cd server
npm install
cd ..\frontend
npm install
```

## Run the app

Use two terminals.

Terminal 1, API (port 3001):

```powershell
cd server
npm run dev
```

You should see `Twiggy Genie server listening on http://0.0.0.0:3001`.

Terminal 2, web app (port 5173):

```powershell
cd frontend
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

Sign up with an email and password. The account is stored in `twiggy.db`. Then ask Genie for a dish, add it to the cart, and preview the order. AI chat needs `GROQ_API_KEY`. Login, the menu API, and the cart work without it.

Catalog retrieval works directly against SQLite and requires no indexing step or external embedding service.

## Useful checks

Check API access and whether Groq lists the configured model:

```powershell
node --env-file=.env frontend/scripts/check-groq-models.cjs
```

Test a live Groq chat completion using the project-root `.env`:

```powershell
node --env-file=.env frontend/scripts/test-groq-chat.cjs
```

Check that the configured model returns a valid function call:

```powershell
node --env-file=.env frontend/scripts/test-groq-tool-calling.cjs
```

The script uses `openai/gpt-oss-20b` by default. To test another model enabled
for your account, set `GROQ_MODEL` in `.env`. Keep the API key in the root
`.env`; never put it in frontend source or expose it to the browser.

Run the backend baseline tests (including existing order and MCP flows):

```powershell
cd server
npm test
```

The server applies versioned SQLite schema migrations on startup. The initial migration is idempotent and adopts an existing database without dropping catalog or user data.

Health, including restaurant and dish counts from the database:

```powershell
curl http://127.0.0.1:3001/api/health
```

Production-style start, after a build:

```powershell
cd server
npm run build
npm start
```

```powershell
cd D:\Twiggy_Genni\frontend
npm run build
npm run preview
```

## Run with Docker Desktop

Install and start Docker Desktop with the WSL 2 backend, then open PowerShell
in the project root. Keep the existing root `.env` file configured with
`GROQ_API_KEY`; it is passed to the container at runtime and excluded from the
image build.

Build and start the app:

```powershell
docker compose config
docker compose up --build -d
docker compose ps
```

Open [http://localhost:3001](http://localhost:3001). Check the API with:

```powershell
Invoke-RestMethod http://localhost:3001/api/health
```

View logs with `docker compose logs -f` (press Ctrl+C to exit), and stop the
app with `docker compose down`. SQLite data is kept in the `twiggy-data` Docker
volume when the container is recreated. Do not run `docker compose down -v`
unless you intend to delete that database.

The Docker volume is separate from `server/storage` on your computer. The
container starts with a newly seeded catalog; existing local accounts and
orders are not copied into it.

## Run with Jenkins

The root `Jenkinsfile` runs backend tests in Node 22, builds and starts the app
with Docker Compose, then checks `http://127.0.0.1:3001/api/health`. Configure
the Jenkins agent with Docker, Docker Compose, and `curl` available, and add
the Groq key under **Manage Jenkins → Credentials** as a **Secret text**
credential with the ID `GROQ_API_KEY`. Create a Pipeline job that uses this
repository and its `Jenkinsfile`; the deployment is available at
`http://localhost:3001` on the Jenkins host.

The pipeline creates a temporary root `.env` for Compose and removes it when
the deploy step exits. It refuses to overwrite an existing `.env` in a reused
Jenkins workspace.

## Ports and files

| Piece | Where |
| --- | --- |
| Web app | http://localhost:5173 |
| API and MCP | http://127.0.0.1:3001 (`/api/...` and `/mcp`) |
| Config | Project-root `.env` |
| Database | `server/storage/twiggy.db` plus the `-wal` and `-shm` files |
| Menu source data | `data/restaurants.json`, `data/dishes.json` |
