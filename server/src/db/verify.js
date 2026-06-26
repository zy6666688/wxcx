if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const { verifyStorage } = require('./storage-admin');

verifyStorage()
  .then((result) => {
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
