import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const cards = JSON.parse(readFileSync(new URL("./github-cards.json", import.meta.url), "utf8"));
const owners = {
  adilet: "Адилет",
  iskak: "Искак",
  atai: "Атай",
  diana: "Диана",
};
const areas = {
  api: "API и WebSocket",
  web: "Веб-консоль и PWA",
  ml: "Модели и данные РЖЯ",
  mobile: "Android",
  qa: "Ручная приемка",
  analytics: "Аналитика и сбор жестов",
  devops: "Интеграция и CI",
  business: "Клиенты и продажи",
  presentation: "Подготовка защиты",
};
const labels = [
  { name: "task", color: "1d76db", description: "Задача с критериями приемки" },
  { name: "bug", color: "d73a4a", description: "Подтвержденная ошибка" },
  { name: "priority:p0", color: "b60205", description: "Критичный путь или выпуск" },
  { name: "priority:p1", color: "fbca04", description: "Запланированный результат спринта" },
  ...Object.entries(owners).map(([role, name]) => ({
    name: `owner:${role}`, color: "5319e7", description: name,
  })),
  ...Object.entries(areas).map(([area, description]) => ({
    name: `area:${area}`, color: "0e8a16", description,
  })),
];

function gh(args, payload) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    input: payload === undefined ? undefined : JSON.stringify(payload),
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
  });
  if (result.error?.code === "ENOENT") {
    throw new Error("Установите GitHub CLI (gh) для применения изменений.");
  }
  if (result.error || result.status !== 0) {
    throw new Error(result.stderr?.trim() || result.error?.message || `gh exit ${result.status}`);
  }
  return result.stdout;
}

function api(endpoint, method = "GET", payload) {
  const args = ["api", "--method", method, endpoint];
  if (payload !== undefined) args.push("--input", "-");
  const response = gh(args, payload);
  return response ? JSON.parse(response) : null;
}

function list(endpoint) {
  return JSON.parse(gh(["api", "--paginate", "--slurp", endpoint])).flat();
}

function marker(id) {
  return `<!-- echosign-card:${id} -->`;
}

function checklist(items) {
  return items.map((item) => `- [ ] ${item}`).join("\n");
}

function issueBody(card, issues) {
  const dependencies = card.dependencies.map((id) => {
    const issue = issues.get(id);
    return `- [${id} (#${issue.number})](${issue.html_url})`;
  });
  return [
    marker(card.id),
    `- Ответственный - ${owners[card.owner]}`,
    `- Срок - ${card.due} по Бишкеку`,
    `- Ветка от dev - \`${card.branch}\``,
    "",
    "## Результат",
    "",
    card.outcome,
    "",
    "## Порядок работы",
    "",
    checklist(card.checklist),
    "",
    "## Критерии приемки",
    "",
    checklist(card.acceptance),
    "",
    "## Зависимости",
    "",
    dependencies.length ? dependencies.join("\n") : "Самостоятельная задача.",
    "",
  ].join("\n");
}

function indexIssues(existing) {
  const issues = new Map();
  for (const issue of existing) {
    if (issue.pull_request) continue;
    for (const card of cards) {
      if (!issue.body?.includes(marker(card.id))) continue;
      if (issues.has(card.id)) {
        throw new Error(`Один идентификатор ${card.id} найден в двух карточках. Проверьте их на доске.`);
      }
      issues.set(card.id, issue);
    }
  }
  return issues;
}

function loadProject(options) {
  if (!options["project-number"]) return undefined;
  const project = JSON.parse(gh([
    "project", "view", options["project-number"],
    "--owner", options["project-owner"], "--format", "json",
  ]));
  if (!project.id || project.closed) {
    throw new Error("Укажите открытый GitHub Project, доступный на запись.");
  }
  return project.id;
}

function attachToProject(projectId, issue) {
  if (!projectId) return;
  const query = `mutation($project: ID!, $content: ID!) {
    addProjectV2ItemById(input: { projectId: $project, contentId: $content }) {
      item { id }
    }
  }`;
  const result = api("graphql", "POST", {
    query, variables: { project: projectId, content: issue.node_id },
  });
  // GitHub returns the existing project item ID when the issue is already linked.
  if (!result.data?.addProjectV2ItemById?.item?.id) {
    throw new Error(`Карточка #${issue.number} сохранена. Не удалось добавить ее в GitHub Project.`);
  }
}

function hasAssignee(issue, login) {
  return issue.assignees.some((assignee) => assignee.login.toLowerCase() === login.toLowerCase());
}

function applyBoard(repo, options, assignees) {
  if (!repo.has_issues) throw new Error("Включите Issues в настройках репозитория.");
  const endpoint = `repos/${repo.full_name}`;
  const projectId = loadProject(options);
  const issues = indexIssues(list(`${endpoint}/issues?state=all&per_page=100`));
  const labelNames = new Set(
    list(`${endpoint}/labels?per_page=100`).map((label) => label.name.toLowerCase()),
  );

  for (const login of new Set(assignees.values())) {
    api(`${endpoint}/assignees/${login}`);
  }
  for (const label of labels) {
    if (labelNames.has(label.name)) continue;
    api(`${endpoint}/labels`, "POST", label);
    console.log(`+ метка ${label.name}`);
  }
  for (const card of cards) {
    let issue = issues.get(card.id);
    const login = assignees.get(card.owner);
    if (!issue) {
      issue = api(`${endpoint}/issues`, "POST", {
        title: `[${card.id}] ${card.title}`,
        body: issueBody(card, issues),
        labels: ["task", `owner:${card.owner}`, `area:${card.area}`, `priority:${card.priority}`],
        assignees: login ? [login] : [],
      });
      console.log(`+ ${card.id} ${issue.html_url}`);
      issues.set(card.id, issue);
    } else {
      console.log(`= ${card.id} ${issue.html_url}`);
    }
    if (login && !hasAssignee(issue, login)) {
      issue = api(`${endpoint}/issues/${issue.number}/assignees`, "POST", { assignees: [login] });
      if (!hasAssignee(issue, login)) {
        throw new Error(`Карточка #${issue.number} сохранена. GitHub не назначил ${login}.`);
      }
    }
    attachToProject(projectId, issue);
  }
}

function applyBranches(repo, taskBranches) {
  const endpoint = `repos/${repo.full_name}`;
  const branches = new Map(
    list(`${endpoint}/branches?per_page=100`).map((branch) => [branch.name, branch.commit.sha]),
  );
  if (!branches.has("main")) throw new Error("В GitHub нужна ветка main с первым коммитом.");
  const target = taskBranches ? ["dev", ...cards.map((card) => card.branch)] : ["dev"];
  for (const name of target) {
    if (branches.has(name)) {
      console.log(`= ${name}`);
      continue;
    }
    const base = name === "dev" ? "main" : "dev";
    const created = api(`${endpoint}/git/refs`, "POST", {
      ref: `refs/heads/${name}`, sha: branches.get(base),
    });
    branches.set(name, created.object.sha);
    console.log(`+ ${name} от ${base}`);
  }
}

function printPreview(mode, options) {
  console.log("Предпросмотр. Для записи в GitHub укажите --apply --repo OWNER/REPO.");
  if (mode === "board") {
    console.log(`Метки (${labels.length}) - ${labels.map((label) => label.name).join(", ")}`);
    for (const card of cards) {
      console.log(`${card.id} ${card.due} ${owners[card.owner]} ${card.branch} - ${card.title}`);
    }
  } else {
    console.log("dev от main");
    if (options["task-branches"]) {
      for (const card of cards) console.log(`${card.branch} от dev`);
    }
  }
}

function parseAssignees(entries) {
  const assignees = new Map();
  for (const entry of entries) {
    const match = /^(adilet|iskak|atai|diana)=([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(entry);
    if (!match || !Object.hasOwn(owners, match[1]) || assignees.has(match[1]) || match[2].length > 39) {
      throw new Error("Укажите каждый логин один раз в формате --assignee adilet=LOGIN.");
    }
    assignees.set(match[1], match[2]);
  }
  return assignees;
}

function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode !== "board" && mode !== "branches") throw new Error("Choose board or branches.");
  const { values: options } = parseArgs({
    args,
    options: {
      apply: { type: "boolean" },
      repo: { type: "string" },
      help: { type: "boolean", short: "h" },
      ...(mode === "board" ? {
        "project-number": { type: "string" },
        "project-owner": { type: "string" },
        assignee: { type: "string", multiple: true, default: [] },
      } : {
        "task-branches": { type: "boolean" },
      }),
    },
  });
  if (options.help) {
    const extra = mode === "board"
      ? "[--project-owner OWNER --project-number N] [--assignee ROLE=LOGIN]"
      : "[--task-branches]";
    console.log(`node scripts/github-bootstrap.mjs ${mode} [--apply --repo OWNER/REPO] ${extra}`);
    return;
  }

  const projectOwner = options["project-owner"];
  const projectNumber = options["project-number"];
  if (Boolean(projectOwner) !== Boolean(projectNumber)
    || (projectOwner && !/^(?:@me|[a-z0-9]+(?:-[a-z0-9]+)*)$/i.test(projectOwner))
    || (projectNumber && !/^[1-9][0-9]*$/.test(projectNumber))) {
    throw new Error("Укажите --project-owner OWNER и --project-number N вместе.");
  }
  const assignees = parseAssignees(options.assignee ?? []);
  if (!options.apply) {
    printPreview(mode, options);
    return;
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9_.-]+$/i.test(options.repo ?? "")
    || [".", ".."].includes(options.repo.split("/")[1])) {
    throw new Error("Для --apply укажите --repo OWNER/REPO.");
  }

  const repo = api(`repos/${options.repo}`);
  console.log(`Репозиторий ${repo.full_name}`);
  if (mode === "board") applyBoard(repo, options, assignees);
  else applyBranches(repo, options["task-branches"]);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
