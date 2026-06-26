if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const { importAppState } = require('./storage-admin');

importAppState()
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
