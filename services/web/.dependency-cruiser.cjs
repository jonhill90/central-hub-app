/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "components-no-server-readers",
      comment: "UI components under src/components/ must not runtime-import Node built-ins, pg, or server-only readers.",
      severity: "error",
      from: {
        path: "^(services/web/)?src/components/",
      },
      to: {
        path: "^(node:)?(fs|fs/promises|sqlite)$|^pg$|^(services/web/)?src/lib/(catalog|facts-pg|runs-pg|loop-control)\\.ts$|^(services/web/)?src/lib/auth/config\\.ts$",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "app-no-direct-readers",
      comment: "Routes and pages under src/app/ should go through src/lib/hub.ts rather than direct reader modules.",
      severity: "error",
      from: {
        path: "^(services/web/)?src/app/",
      },
      to: {
        path: "^(services/web/)?src/lib/(catalog|agents|notebook|systems|work|facts|runs)\\.ts$",
      },
    },
    {
      name: "only-facts-pg-imports-pg",
      comment: "Only src/lib/facts-pg.ts may import the pg driver directly.",
      severity: "error",
      from: {
        pathNot: "^(services/web/)?src/lib/facts-pg\\.ts$",
      },
      to: {
        path: "^pg$",
      },
    },
    {
      name: "no-circular",
      comment: "Surface circular module dependencies inside services/web/src without breaking pre-existing dictionary-visual packs.",
      severity: "warn",
      from: {},
      to: {
        circular: true,
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
  },
};
