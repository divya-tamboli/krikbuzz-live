import bcrypt from "bcryptjs";
import { User } from "./models.js";

export async function seedAdmin(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn("ADMIN_EMAIL/ADMIN_PASSWORD are unset; no admin account was seeded.");
    return;
  }
  if (password.length < 12) {
    throw new Error("ADMIN_PASSWORD must contain at least 12 characters.");
  }
  const existing = await User.findOne({ email });
  if (existing) {
    if (!(await bcrypt.compare(password, existing.passwordHash))) {
      throw new Error("ADMIN_EMAIL already belongs to an account with a different password.");
    }
    if (existing.role !== "admin") {
      existing.role = "admin";
      await existing.save();
    }
    return;
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await User.create({ name: "Match Admin", email, passwordHash, role: "admin" });
}
