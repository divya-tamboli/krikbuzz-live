import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { User, type UserRole } from "./models.js";

const credentialsSchema = z.object({
  email: z.string().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(8).max(128)
});

const signupSchema = credentialsSchema.extend({
  name: z.string().trim().min(1).max(40)
});

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }
  return secret;
}

function issueToken(user: AuthUser): string {
  const expiresIn = (process.env.JWT_EXPIRES_IN ?? "7d") as SignOptions["expiresIn"];
  return jwt.sign(user, jwtSecret(), { expiresIn });
}

export async function signup(input: unknown): Promise<{ token: string; user: AuthUser }> {
  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) throw Object.assign(new Error(parsed.error.issues[0]?.message ?? "Invalid signup details."), { status: 400 });
  const existing = await User.findOne({ email: parsed.data.email });
  if (existing) throw Object.assign(new Error("An account with that email already exists."), { status: 409 });
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const userDoc = await User.create({ ...parsed.data, passwordHash, role: "fan" });
  const user: AuthUser = {
    id: userDoc.id,
    name: userDoc.name,
    email: userDoc.email,
    role: userDoc.role
  };
  return { token: issueToken(user), user };
}

export async function login(input: unknown): Promise<{ token: string; user: AuthUser }> {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) throw Object.assign(new Error(parsed.error.issues[0]?.message ?? "Invalid login details."), { status: 400 });
  const userDoc = await User.findOne({ email: parsed.data.email });
  if (!userDoc || !(await bcrypt.compare(parsed.data.password, userDoc.passwordHash))) {
    throw Object.assign(new Error("Email or password is incorrect."), { status: 401 });
  }
  const user: AuthUser = {
    id: userDoc.id,
    name: userDoc.name,
    email: userDoc.email,
    role: userDoc.role
  };
  return { token: issueToken(user), user };
}

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const authorization = req.header("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Sign in to continue." });
    return;
  }
  try {
    req.user = jwt.verify(authorization.slice(7), jwtSecret()) as AuthUser;
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      res.status(401).json({ error: "Your session has expired. Sign in again." });
      return;
    }
    next(error);
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== "admin") {
    res.status(403).json({ error: "Admin access is required for this action." });
    return;
  }
  next();
}
