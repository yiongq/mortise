import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { parse } from "yaml";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
interface Service {
  image: string;
  command?: string[];
  networks: string[];
  ports?: string[];
  volumes?: string[];
  secrets?: string[];
  env_file?: string[];
  environment?: Record<string, string>;
  profiles?: string[];
  restart?: string;
  cap_drop?: string[];
  security_opt?: string[];
  read_only?: boolean;
  depends_on?: Record<string, unknown>;
}
interface Compose {
  name: string;
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean } | null>;
  volumes: Record<string, unknown>;
  secrets: Record<string, { file: string }>;
}
const load = () =>
  parse(readFileSync(join(repository, "compose.deploy.yaml"), "utf8"), {
    merge: true,
  }) as Compose;

test("deploy-tunnel 验收 3: 上线 compose 的端口和网络和 spec 的表一样", () => {
  const { name, services, networks } = load();
  expect(name).toBe("mortise");
  expect(
    Object.fromEntries(
      Object.entries(services).map(([service, s]) => [
        service,
        { networks: [...s.networks].sort(), ports: s.ports ?? [] },
      ]),
    ),
  ).toEqual({
    db: { networks: ["data"], ports: [] },
    // 装机和升级时手动跑一次的迁移，不随 up 起来。
    migrate: { networks: ["data"], ports: [] },
    serve: {
      networks: ["data", "edge", "egress"],
      ports: ["127.0.0.1:${SERVE_PORT:?}:8000"],
    },
    worker: { networks: ["data", "egress"], ports: [] },
    "casdoor-db": { networks: ["casdoor-data"], ports: [] },
    casdoor: {
      networks: ["casdoor-data", "edge", "egress"],
      ports: ["127.0.0.1:${LOGIN_PORT:?}:8000"],
    },
    cloudflared: { networks: ["edge", "egress"], ports: [] },
    backup: { networks: ["casdoor-data", "data"], ports: [] },
  });
  expect(services.migrate!.profiles).toEqual(["setup"]);
  // 不出网的三张网；egress 是普通网络。
  expect(networks).toEqual({
    data: { internal: true },
    "casdoor-data": { internal: true },
    edge: { internal: true },
    egress: null,
  });
});

test("deploy-tunnel 验收 3: 挂载只来自本机配置目录和具名卷，没有 cert.pem 或 ~/.cloudflared", () => {
  const compose = load();
  const named = Object.keys(compose.volumes);
  const sources = [
    ...Object.values(compose.services).flatMap((s) => s.volumes ?? []),
    ...Object.values(compose.secrets).map((s) => s.file),
    ...Object.values(compose.services).flatMap((s) => s.env_file ?? []),
  ];
  expect(sources.length).toBeGreaterThan(8);
  for (const source of sources) {
    expect(source).not.toMatch(/cert\.pem|\.cloudflared/);
    expect(
      source.startsWith("${DEPLOY_DIR:?}/") || named.includes(source.split(":", 1)[0]!),
      source,
    ).toBe(true);
    expect(source).not.toContain("..");
  }
  // 整个配置目录或它的 secrets/ 不进任何容器；备份目录只有 backup 看得到。
  const binds = Object.entries(compose.services).flatMap(([service, s]) =>
    (s.volumes ?? []).map((volume) => `${service} ${volume}`),
  );
  expect(binds.filter((bind) => bind.includes("${DEPLOY_DIR")).sort()).toEqual([
    "backup ${DEPLOY_DIR:?}/backups:/backups",
    "casdoor ${DEPLOY_DIR:?}/casdoor:/conf:ro",
    "cloudflared ${DEPLOY_DIR:?}/cloudflared:/etc/cloudflared:ro",
    "serve ${DEPLOY_DIR:?}/serve:/run/mortise:ro",
    "worker ${DEPLOY_DIR:?}/worker:/run/mortise:ro",
  ]);
  expect(compose.services.db!.secrets).toEqual(["db-password"]);
  expect(compose.services["casdoor-db"]!.secrets).toEqual(["casdoor-db-password"]);
});

test("deploy-tunnel 验收 3: 沿用演示 compose 的加固，外来镜像按摘要钉死，长跑的服务会自己重起", () => {
  const { services } = load();
  const demo = parse(readFileSync(join(repository, "compose.demo.yaml"), "utf8")) as Compose;
  expect(services.casdoor!.image).toBe(demo.services.casdoor!.image);
  expect(services.casdoor!.read_only).toBe(true);
  for (const [name, service] of Object.entries(services)) {
    if (!service.image.startsWith("mortise"))
      expect(service.image, name).toMatch(/@sha256:[0-9a-f]{64}$/);
    if (!["db", "casdoor-db"].includes(name)) {
      expect(service.cap_drop, name).toEqual(["ALL"]);
      expect(service.security_opt, name).toEqual(["no-new-privileges:true"]);
    }
    if (name !== "migrate") expect(service.restart, name).toBe("unless-stopped");
  }
  // 备份镜像里的 node 和数据库客户端也按摘要钉死，客户端和库是同一个版本。
  const backup = readFileSync(join(repository, "packages/server/deploy/backup.Dockerfile"), "utf8");
  const bases = [...backup.matchAll(/(?:^FROM |--from=)(\S+)/gm)].map((match) => match[1]!);
  expect(bases).toHaveLength(2);
  for (const base of bases) expect(base).toMatch(/@sha256:[0-9a-f]{64}$/);
  expect(bases).toContain(services.db!.image);
});

test("deploy-tunnel 验收 3: compose 里用业务镜像起的脚本都在镜像里", () => {
  const scripts = Object.entries(load().services)
    .filter(([, service]) => service.image === "mortise:current")
    .map(([name, { command = [] }]) => [name, command.find((part) => /\.(?:mjs|ts)$/.test(part))]);
  expect(scripts.map(([name]) => name).sort()).toEqual(["migrate", "serve", "worker"]);
  // 镜像的工作目录是 /app/packages/server（验收 1 守着）。
  for (const [name, script] of scripts)
    expect(existsSync(join(repository, "packages/server", script ?? "missing")), name).toBe(true);
});

test("deploy-tunnel 验收 9: 备份镜像里有备份和恢复脚本，连同它们引用的文件", () => {
  const directory = join(repository, "packages/server/deploy");
  const dockerfile = readFileSync(join(directory, "backup.Dockerfile"), "utf8");
  const copied = /^COPY (packages.+) \/app\/$/m.exec(dockerfile)![1]!.split(" ");
  expect(dockerfile).toMatch(/^WORKDIR \/app$/m);
  expect(dockerfile).toMatch(/^CMD \["node", "backup\.mjs"\]$/m);
  const needed = new Set(["backup.mjs", "restore.mjs"]);
  for (const file of needed)
    for (const [, name] of readFileSync(join(directory, file), "utf8").matchAll(
      /from "\.\/([^"]+)"/g,
    ))
      needed.add(name!);
  expect(needed.size).toBeGreaterThan(2);
  expect(copied.sort()).toEqual([...needed].map((f) => `packages/server/deploy/${f}`).sort());
});
