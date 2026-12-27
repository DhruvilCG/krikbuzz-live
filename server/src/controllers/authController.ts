import type { Request, Response } from 'express';
import * as auth from '../services/auth/authService';
import { loginBody, profileBody, signupBody } from '../utils/validation';

export const signup = async (req: Request, res: Response) => { res.status(201).json(await auth.signup(signupBody.parse(req.body))); };
export const login = async (req: Request, res: Response) => {
  const { email, password } = loginBody.parse(req.body);
  res.json(await auth.login(email, password, req.ip ?? ''));
};
export const me = async (req: Request, res: Response) => { res.json({ user: req.user, stats: await auth.profileStats(req.user!.id) }); };
export const signOutEverywhere = async (req: Request, res: Response) => { res.json(await auth.signOutEverywhere(req.user!.id)); };
export const updateMe = async (req: Request, res: Response) => { res.json(await auth.updateProfile(req.user!.id, profileBody.parse(req.body))); };
