import crypto from 'node:crypto';
import GuestRepository from '../repositories/GuestRepository.js';
import AuthService from '../services/AuthService.js';
import {
    normalizeRegistrationInput,
    validateRegistrationInput
} from '../services/RegistrationService.js';
import { normalizeAuthReturnTo } from '../utils/authRedirect.js';
import { normalizePublicLanguage } from '../services/RegistrationService.js';
import EmailVerificationService from '../services/EmailVerificationService.js';
import PasswordResetService from '../services/PasswordResetService.js';

class GuestController {
    async register(req, res) {
        try {
            const input = normalizeRegistrationInput(req.body);
            const validationError = validateRegistrationInput(input);

            if (validationError) {
                return res.status(400).json({
                    error: validationError
                });
            }

            const existing = await GuestRepository.findByEmail(input.email);

            const returnTo = normalizeAuthReturnTo(req.body.returnTo);

            if (existing) {
                const issued = await EmailVerificationService.issue(existing, returnTo);
                if (!issued.sent) {
                    res.set('Retry-After', '60');
                    return res.status(429).json({ success: false, error: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.', message: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.' });
                }
                return res.json({
                    success: true,
                    redirect: `/gostinaya/check-email?email=${encodeURIComponent(existing.email)}&lang=${normalizePublicLanguage(req.body.language)}`
                });
            }

            const passwordHash = await AuthService.hashPassword(crypto.randomBytes(32).toString('hex'));

            const guest = await GuestRepository.create({
                ...input,
                passwordHash
            });

            const issued = await EmailVerificationService.issue(guest, returnTo);
                if (!issued.sent) {
                    res.set('Retry-After', '60');
                    return res.status(429).json({ success: false, error: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.', message: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.' });
                }

            return res.json({
                success: true,
                redirect: `/gostinaya/check-email?email=${encodeURIComponent(guest.email)}&lang=${input.language}`
            });
        } catch (err) {
            console.error(err);

            return res.status(500).json({
                error: 'Не удалось завершить регистрацию или отправить письмо. Повторите попытку. / Could not complete registration or send the message. Please try again.'
            });
        }
    }

    async login(req, res) {
        try {
            const email = String(req.body.email || '').trim().toLowerCase();
            const password = String(req.body.password || '');

            if (email && !password) {
                if (!/^\S+@\S+\.\S+$/.test(email)) {
                    return res.status(400).json({ message: 'Укажите корректный e-mail. / Enter a valid e-mail address.' });
                }
                const guest = await GuestRepository.findByEmail(email);
                if (guest && Number(guest.is_blocked) !== 1) {
                    const issued = await EmailVerificationService.issue(guest, normalizeAuthReturnTo(req.body.returnTo));
                    if (!issued.sent) {
                        res.set('Retry-After', '60');
                        return res.status(429).json({ success: false, message: 'Подождите 60 секунд перед повторной отправкой. Используйте последнее полученное письмо. / Wait 60 seconds before requesting another link. Use the latest message received.' });
                    }
                }
                return res.json({ success: true, redirect: `/gostinaya/check-email?email=${encodeURIComponent(email)}&lang=${normalizePublicLanguage(req.body.language)}` });
            }

            if (!email || !password) {
                return res.status(400).json({
                    message: 'E-mail и пароль обязательны. / E-mail and password are required.'
                });
            }

            const guest = await GuestRepository.findByEmail(email);

            if (!guest) {
                return res.status(401).json({
                    message: 'Неверный e-mail или пароль. / Invalid e-mail or password.'
                });
            }

            const passwordIsValid = await AuthService.verifyPassword(
                password,
                guest.password_hash
            );

            if (!passwordIsValid) {
                return res.status(401).json({
                    message: 'Неверный e-mail или пароль. / Invalid e-mail or password.'
                });
            }

            if (!guest.email_verified_at) {
                return res.status(403).json({
                    message: 'Сначала подтвердите e-mail по ссылке из письма. / Confirm your e-mail using the link in the message first.'
                });
            }

            if (Number(guest.is_blocked) === 1) {
                return res.status(403).json({
                    message: 'Доступ к аккаунту приостановлен модератором. / Account access is suspended.'
                });
            }

            req.session.guest = {
                id: guest.id,
                name: guest.name,
                email: guest.email,
                role: guest.role,
                language: guest.language
            };

            await new Promise((resolve, reject) => {
                req.session.save((error) => error ? reject(error) : resolve());
            });

            const returnTo = normalizeAuthReturnTo(req.body.returnTo);

            return res.json({
                success: true,
                language: guest.language === 'en' ? 'en' : 'ru',
                redirect: returnTo || '/gostinaya/hall'
            });
        } catch (err) {
            console.error(err);

            return res.status(500).json({
                message: 'Внутренняя ошибка сервера. / Internal server error.'
            });
        }
    }

    async resendVerification(req, res) {
        try {
            const email = String(req.body.email || '').trim().toLowerCase();
            const guest = email ? await GuestRepository.findByEmail(email) : null;

            if (guest && Number(guest.is_blocked) !== 1) {
                const issued = await EmailVerificationService.issue(guest);
                if (!issued.sent) {
                    res.set('Retry-After', '60');
                    return res.status(429).json({ success: false, error: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.', message: 'Подождите 60 секунд перед повторной отправкой. / Wait 60 seconds before requesting another link.' });
                }
            }

            return res.json({
                success: true,
                message: 'Если адрес ожидает подтверждения, письмо отправлено. / If the address is awaiting confirmation, the message has been sent.'
            });
        } catch (error) {
            console.error(error);
            return res.status(503).json({
                message: 'Не удалось отправить письмо. Попробуйте позже. / Could not send the message. Try again later.'
            });
        }
    }

  async requestPasswordReset(req, res) {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();

      if (!email) {
        return res.status(400).json({
          message: 'Укажите e-mail. / Enter your e-mail.'
        });
      }

      await PasswordResetService.request(email);

      return res.json({
        success: true,
        message: 'Если такой e-mail зарегистрирован, письмо будет отправлено. / If this e-mail is registered, a message will be sent.'
      });
    } catch (error) {
      console.error(error);

      return res.status(500).json({
        message: 'Не удалось отправить письмо. / Could not send the message.'
      });
    }
  }
}

export default new GuestController();
