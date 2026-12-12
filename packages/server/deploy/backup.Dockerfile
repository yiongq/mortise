# 备份和恢复用的镜像：和库同一个版本的 pg_dump、pg_restore，加一个 node。脚本只用 node 自带的模块，
# 所以不装依赖。升级 Postgres 时这里和 compose.deploy.yaml 的 db 一起改。
FROM postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42
COPY --from=node:22-bookworm@sha256:a9d1a8d55c021ed343f07bf360b214da01a663c00e1ea1ab925e64b296611a31 /usr/local/bin/node /usr/local/bin/node
COPY packages/server/deploy/directory.mjs packages/server/deploy/backup.mjs packages/server/deploy/restore.mjs /app/
WORKDIR /app
ENTRYPOINT []
CMD ["node", "backup.mjs"]
