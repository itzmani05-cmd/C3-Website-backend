// Creates an admin account. Run from the server folder:  node scripts/create-admin.js
// The password is typed at a hidden prompt, so it is not saved in shell history.
const path = require('path');
const readline = require('readline');
const { Writable } = require('stream');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');

let muted = false;
const output = new Writable({
  write(chunk, encoding, callback) {
    if (!muted) process.stdout.write(chunk, encoding);
    callback();
  }
});

const ask = (rl, question, hidden = false) => new Promise((resolve) => {
  rl.question(question, (answer) => {
    if (hidden) {
      muted = false;
      process.stdout.write('\n');
    }
    resolve(answer);
  });
  muted = hidden;
});

const main = async () => {
  if (!process.stdin.isTTY) {
    throw new Error('Run this in an interactive terminal.');
  }
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MONGODB_URI is not set in server/.env');

  await mongoose.connect(uri);
  console.log(`Connected to database "${mongoose.connection.name}" on ${mongoose.connection.host}`);

  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  try {
    const name = (await ask(rl, 'Admin name: ')).trim();
    const email = (await ask(rl, 'Admin email: ')).trim().toLowerCase();
    if (!name) throw new Error('Name is required.');
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid email address.');
    if (await User.exists({ email })) {
      throw new Error('A user with this email already exists. Nothing was changed.');
    }

    const password = await ask(rl, 'Password (min 8 characters): ', true);
    if (password.length < 8) throw new Error('Password must be at least 8 characters.');
    if (password !== await ask(rl, 'Repeat password: ', true)) {
      throw new Error('Passwords do not match.');
    }

    await User.create({ name, email, password: await bcrypt.hash(password, 10), role: 'admin' });
    console.log(`Admin created: ${email}`);
  } finally {
    rl.close();
  }
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
