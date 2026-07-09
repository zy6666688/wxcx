if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const { importAppState } = require('./storage-admin');

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('生产环境禁止导入旧 app_state；生产库只能执行 db:migrate'), {
      code: 'PRODUCTION_DATA_IMPORT_FORBIDDEN'
    });
  }
  return importAppState();
}

main()
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
