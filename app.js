import newsletterLegal from './config/newsletterLegal.js';
import { NEWSLETTER_CONSENT_VERSION } from './utils/newsletterConsent.js';
import AuthService from './services/AuthService.js';
import GuestController from './controllers/GuestController.js';
import GuestRepository from './repositories/GuestRepository.js';
import DiscussionRepository from './repositories/DiscussionRepository.js';
import ArticleDiscussionRepository from './repositories/ArticleDiscussionRepository.js';
import ArticleMetadataService from './services/ArticleMetadataService.js';
import ArticleDiscussionListService from './services/ArticleDiscussionListService.js';
import GhostWebhookService from './services/GhostWebhookService.js';
import NotificationRepository from './repositories/NotificationRepository.js';
import NotificationService from './services/NotificationService.js';
import NewsPublicationService from './services/NewsPublicationService.js';
import ModerationRepository from './repositories/ModerationRepository.js';
import EmailVerificationService from './services/EmailVerificationService.js';
import PasswordResetService from './services/PasswordResetService.js';
import NewsletterSignupService from './services/NewsletterSignupService.js';
import NewsletterDeliveryService from './services/NewsletterDeliveryService.js';
import GhostApiService from './services/GhostApiService.js';
import { newsletterPublication } from './services/NewsletterPublication.js';
import { createArticleDiscussionRedirectHandler } from './controllers/ArticleDiscussionController.js';
import requireGuest from './middleware/requireGuest.js';
import { preventLoungePageCaching, redirectAuthenticatedGuest } from './middleware/authNavigation.js';
import {
    PUBLIC_READ_ROOMS,
    isGuestReadEnabled,
    isPublicRoom,
    requireGuestOrPublic
} from './middleware/guestMode.js';
import moderationRouter from './routes/moderation.js';
import reportsRouter from './routes/reports.js';
import translationsRouter from './routes/translations.js';
import express from 'express';
import expressLayouts from 'express-ejs-layouts';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import morgan from 'morgan';
import rooms from './config/rooms.js';
import db from './database/db.js';
import session from 'express-session';
import sessionFileStore from 'session-file-store';
import { addReturnTo, normalizeAuthReturnTo } from './utils/authRedirect.js';
import { normalizePublicLanguage } from './services/RegistrationService.js';
import { formatMoscowDateTime } from './utils/dateTime.js';
import { linkifyText } from './utils/linkifyText.js';
import { isModerator } from './services/ModerationPolicy.js';
import {
    loginCredentialRateLimit,
    loginIpRateLimit,
    messagePublicationRateLimit,
    passwordResetCompletionRateLimit,
    passwordResetRequestEmailRateLimit,
    passwordResetRequestIpRateLimit,
    registrationRateLimit,
    reportPublicationRateLimit,
    topicPublicationRateLimit,
    verificationResendRateLimit,
    newsletterSignupRateLimit
} from './middleware/rateLimit.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;
const articleDiscussionRedirect = createArticleDiscussionRedirectHandler(
    ArticleDiscussionRepository,
    GhostWebhookService
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FileStore = sessionFileStore(session);

function publicLanguageFromRequest(req) {
    if (req.query?.lang === 'en' || req.query?.lang === 'ru') {
        return normalizePublicLanguage(req.query.lang);
    }

    const referer = req.get('referer');

    if (referer) {
        try {
            const url = new URL(referer);

            if (url.hostname === 'milenin.pro' || url.hostname.endsWith('.milenin.pro')) {
                if (/^\/en(?:[-/]|$)/i.test(url.pathname)) {
                    return 'en';
                }
            }
        } catch {
            // Ignore malformed Referer and fall back to Russian.
        }
    }

    return 'ru';
}

app.set('view engine', 'ejs');
app.use(expressLayouts);
app.set('layout', 'layouts/main');
app.set('views', path.join(__dirname, 'views'));
morgan.token('safe-path', req => req.path);
app.use(morgan(':method :safe-path :status :response-time ms'));
app.use(express.urlencoded({ extended: true }));

// Only authenticated Ghost post events may use the larger JSON limit.
function authenticateGhostWebhook(req, res, next) {
  const secret =
    req.get('x-ghost-webhook-secret') ||
    req.query.secret;

  if (!process.env.GHOST_WEBHOOK_SECRET || secret !== process.env.GHOST_WEBHOOK_SECRET) {
    return res.status(401).json({
      ok: false,
      error: 'Unauthorized'
    });
  }

  next();
}

const ghostWebhookPaths = [
  '/gostinaya/webhooks/ghost/post-published',
  '/gostinaya/webhooks/ghost/post-updated'
];
app.post(ghostWebhookPaths, authenticateGhostWebhook, express.json({ limit: '1mb' }));

app.use(express.json());

app.use((req, res, next) => {
    res.locals.formatMoscowDateTime = formatMoscowDateTime;
    res.locals.linkifyText = linkifyText;
    next();
});

app.set('trust proxy', 1);

app.use(session({
    store: new FileStore({
        path: path.join(__dirname, 'database', 'sessions'),
        ttl: 60 * 60 * 24 * 30,
        reapInterval: 60 * 60,
        retries: 1
    }),
    name: 'gostinaya.sid',
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 1000 * 60 * 60 * 24 * 30
    }
}));

app.use('/gostinaya', preventLoungePageCaching);

app.use('/gostinaya', (req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    next();
});

app.use(async (req, res, next) => {
    res.locals.currentGuest = null;

    if (!req.session?.guest?.id) {
        return next();
    }

    try {
        const guest = await GuestRepository.findById(req.session.guest.id);

        if (!guest) {
            return req.session.destroy(() => res.redirect('/gostinaya/login'));
        }

        if (Number(guest.is_blocked) === 1) {
            const reason = guest.blocked_reason;
            return req.session.destroy(() => res.status(403).render('auth/blocked', {
                title: 'Доступ приостановлен / Access suspended',
                layout: 'layouts/public',
                reason
            }));
        }

        req.session.guest = {
            ...req.session.guest,
            name: guest.name,
            email: guest.email,
            role: guest.role,
            language: guest.language
        };
        res.locals.currentGuest = req.session.guest;
        return next();
    } catch (error) {
        return next(error);
    }
});

app.use('/gostinaya', redirectAuthenticatedGuest);

app.use(async (req, res, next) => {
    res.locals.notificationUnreadCount = 0;
    res.locals.moderationOpenReportCount = 0;

    if (!req.session?.guest?.id) {
        return next();
    }

    try {
        res.locals.notificationUnreadCount =
            await NotificationRepository.countUnread(
                req.session.guest.id
            );

        if (['admin', 'moderator'].includes(req.session.guest.role)) {
            res.locals.moderationOpenReportCount =
                await ModerationRepository.countOpenReports();
        }

        next();
    } catch (error) {
        next(error);
    }
});

app.use('/gostinaya/public', express.static(path.join(__dirname, 'public')));

async function handleGhostPostWebhook(req, res) {
  try {
    // A missing/unmatched discussion tag must not suppress a published article email.
    // Never run this on post-updated: editing old articles must not email new readers.
    let newsletterDelivery;
    if (req.path.endsWith('/post-published')) {
      const eventPost = req.body?.post?.current || req.body?.post;
      if (!eventPost?.id) throw new Error('Invalid Ghost publication event');
      const post = await GhostApiService.getPostById(eventPost.id);
      const publication = newsletterPublication(post, process.env.APP_URL);
      if (publication) {
        newsletterDelivery = await NewsletterDeliveryService.deliverPublication(publication);
        console.info('Newsletter publication result:', post.id, JSON.stringify(newsletterDelivery));
        if (!newsletterDelivery.ok) throw new Error('Newsletter delivery incomplete');
      }
    }
    const result = await GhostWebhookService.handlePost(req.body);

    if (result.created && result.publication) {
      try {
        await NotificationService.notifyPublication({
          topicId: result.topicId,
          actorId: 2,
          ...result.publication
        });
      } catch (notificationError) {
        console.error('Publication notification error:', notificationError);
      }
    }

    if (newsletterDelivery) result.newsletterDelivery = newsletterDelivery;

    return res.status(200).json({
      ok: true,
      ...result
    });
  } catch (error) {
    console.error('Ghost post webhook error:', error);

    return res.status(500).json({
      ok: false,
      error: 'Webhook processing failed'
    });
  }
}

app.post('/gostinaya/webhooks/ghost/post-published', handleGhostPostWebhook);
app.post('/gostinaya/webhooks/ghost/post-updated', handleGhostPostWebhook);

for (const kind of ['consent', 'privacy']) {
 app.get('/gostinaya/newsletter/' + kind, (req, res) => {
  const language = publicLanguageFromRequest(req);
  const document = newsletterLegal[language][kind];
  res.set('Cache-Control', 'no-store');
  res.render('newsletter/legal', {
   title: document.title, layout: 'layouts/newsletter', language, document,
   documentDraft: process.env.NEWSLETTER_LEGAL_READY !== 'true',
   version: NEWSLETTER_CONSENT_VERSION,
   otherDocument: kind === 'consent' ? 'privacy' : 'consent'
  });
 });
}

app.post('/gostinaya/api/newsletter/subscribe', newsletterSignupRateLimit, async (req, res) => {
  try {
    const result = await NewsletterSignupService.issue({
      email: req.body?.email,
      language: req.body?.language,
      returnTo: req.body?.returnTo,
      consent: req.body?.consent,
      consentVersion: req.body?.consentVersion
    });
    const statusCode = result.status === 'already-subscribed' ? 200 : 202;
    return res.status(statusCode).json({
      ok: true,
      language: result.language,
      status: result.status
    });
  } catch (error) {
    if (error.message === 'CONSENT_REQUIRED') return res.status(400).json({ ok: false, error: 'consent-required' });
    if (error.message === 'INVALID_EMAIL') return res.status(400).json({ ok: false, error: 'invalid-email' });
    console.error('Newsletter signup error:', error);
    return res.status(500).json({ ok: false, error: 'delivery-failed' });
  }
});

app.get('/gostinaya/newsletter/confirm', async (req, res) => {
  try {
    const result = await NewsletterSignupService.confirm(req.query.token);
    const language = result?.language === 'en' ? 'en' : 'ru';
    if (result) {
      const target = new URL(result.returnTo, process.env.APP_URL || 'https://milenin.pro');
      target.searchParams.set('newsletter', 'confirmed');
      return res.redirect(303, `${target.pathname}${target.search}${target.hash}`);
    }
    return res.status(400).render('newsletter/confirmed', {
      title: language === 'en' ? 'Subscription confirmed' : 'Подписка подтверждена',
      layout: 'layouts/newsletter',
      confirmed: false,
      language,
      returnTo: language === 'en' ? '/en/' : '/'
    });
  } catch (error) {
    console.error('Newsletter confirmation error:', error);
    return res.status(500).render('newsletter/confirmed', {
      title: 'Subscription error / Ошибка подписки', layout: 'layouts/newsletter', confirmed: false, language: 'ru', returnTo: '/'
    });
  }
});

app.get('/gostinaya/newsletter/unsubscribe', async (req, res) => {
  try {
    const result = await NewsletterSignupService.previewUnsubscribe(req.query.token);
    const language = result?.language === 'en' ? 'en' : 'ru';
    return res.status(result ? 200 : 400).render('newsletter/unsubscribe', {
      title: language === 'en' ? 'Unsubscribe' : 'Отписка',
      layout: 'layouts/newsletter',
      valid: Boolean(result),
      complete: false,
      language,
      token: result ? req.query.token : ''
    });
  } catch (error) {
    return res.status(500).render('newsletter/unsubscribe', {
      title: 'Unsubscribe error / Ошибка отписки', layout: 'layouts/newsletter', valid: false, complete: false, language: 'ru', token: ''
    });
  }
});

app.post('/gostinaya/newsletter/unsubscribe', async (req, res) => {
  try {
    const result = await NewsletterSignupService.unsubscribe(req.body?.token);
    const language = result?.language === 'en' ? 'en' : 'ru';
    return res.status(result ? 200 : 400).render('newsletter/unsubscribe', {
      title: language === 'en' ? 'Unsubscribed' : 'Подписка отменена',
      layout: 'layouts/newsletter',
      valid: Boolean(result),
      complete: Boolean(result),
      language,
      token: ''
    });
  } catch (error) {
    console.error('Newsletter unsubscribe error:', error);
    return res.status(500).render('newsletter/unsubscribe', {
      title: 'Unsubscribe error / Ошибка отписки', layout: 'layouts/newsletter', valid: false, complete: false, language: 'ru', token: ''
    });
  }
});

app.get('/health', (req, res) => {
  res.status(200).send('Gostinaya is alive');
});

app.get('/gostinaya/register', (req, res) => {
    const returnTo = normalizeAuthReturnTo(req.query.returnTo);
    const lang = publicLanguageFromRequest(req);

    res.render('auth/register', {
        title: lang === 'en' ? 'Registration' : 'Регистрация',
        layout: 'layouts/public',
        email: String(req.query.email || '').trim().slice(0, 254),
        returnTo,
        lang
    });
});

app.get('/gostinaya/check-email', (req, res) => {
    const lang = publicLanguageFromRequest(req);

    res.render('auth/check-email', {
        title: lang === 'en' ? 'Check your inbox' : 'Проверьте почту',
        layout: 'layouts/public',
        email: String(req.query.email || '').trim().slice(0, 254),
        lang
    });
});

// GET (including Express' implicit HEAD) must never consume a sign-in token.
app.get('/gostinaya/verify-email', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const token = typeof req.query.token === 'string' && /^[a-f0-9]{64}$/i.test(req.query.token)
        ? req.query.token : '';
    return res.status(token ? 200 : 400).render('auth/verify-email', {
        title: token ? 'Вход в Гостиную / Sign in to the Lounge' : 'Ссылка недействительна / Invalid link',
        layout: 'layouts/public',
        token,
        returnTo: normalizeAuthReturnTo(req.query.returnTo)
    });
});

app.post('/gostinaya/verify-email', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    try {
        const guest = await EmailVerificationService.verify(req.body.token);

        if (!guest) {
            return res.status(400).render('auth/verify-email', {
                title: 'Ссылка недействительна / Invalid link',
                layout: 'layouts/public',
                token: '',
                returnTo: normalizeAuthReturnTo(req.body.returnTo)
            });
        }

        if (Number(guest.is_blocked) === 1) {
            return res.status(403).render('auth/blocked', { title: 'Доступ приостановлен / Access suspended', layout: 'layouts/public' });
        }
        await new Promise((resolve, reject) => {
            req.session.regenerate((error) => error ? reject(error) : resolve());
        });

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
        return res.redirect(addReturnTo('/gostinaya/welcome', returnTo));
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya', (req, res) => {
    if (!req.session.guest?.id) {
        const lang = publicLanguageFromRequest(req);
        const guestReadEnabled = isGuestReadEnabled();

        if (guestReadEnabled) {
            res.set('X-Robots-Tag', 'index, follow');
        }

        return res.render('public-lounge', {
            title: lang === 'en' ? 'The Lounge' : 'Гостиная',
            layout: 'layouts/public',
            lang,
            guestReadEnabled,
            robotsMeta: guestReadEnabled ? 'index, follow' : ''
        });
    }

    return res.redirect('/gostinaya/hall');
});

app.get('/gostinaya/welcome', requireGuest, (req, res) => {
    const returnTo = normalizeAuthReturnTo(req.query.returnTo);

    const lang = normalizePublicLanguage(req.session.guest.language);

    res.render('auth/welcome', {
        title: lang === 'en' ? 'The Door Is Open' : 'Дверь открыта',
        layout: 'layouts/public',
        guest: req.session.guest,
        returnTo,
        lang
    });
});

app.get('/gostinaya/hall', requireGuestOrPublic, async (req, res, next) => {
  try {
    const hallGuestReadOnly = !req.session.guest?.id;
    const hallRoomFilter = hallGuestReadOnly && isGuestReadEnabled() ? PUBLIC_READ_ROOMS : null;

    if (hallGuestReadOnly && isGuestReadEnabled()) {
        res.set('X-Robots-Tag', 'index, follow');
    }

    const [recentActivity, roomStats, articleDiscussions] = await Promise.all([
        DiscussionRepository.getRecentActivity(15, hallRoomFilter),
        DiscussionRepository.getRoomStats(hallRoomFilter),
        ArticleDiscussionListService.list()
    ]);

    let latestArticle = null;

    const latestDiscussion = [...articleDiscussions]
        .sort((a, b) => {
            const dateA = new Date(a.published_at || a.created_at || 0).getTime();
            const dateB = new Date(b.published_at || b.created_at || 0).getTime();
            return dateB - dateA;
        })[0];

    if (latestDiscussion) {
        try {
            const articlePair = await ArticleMetadataService.getPair(
                latestDiscussion.url_ru,
                latestDiscussion.url_en
            );

            latestArticle = {
                ru: articlePair.ru,
                en: articlePair.en
            };
        } catch (error) {
            console.error('Could not load latest article metadata for Hall:', error.message);
        }
    }

    res.render('hall/index', {
      title: 'Холл / Hall',
      recentActivity,
      roomStats,
      latestArticle,
      guest: req.session.guest,
      guestReadOnly: hallGuestReadOnly,
      robotsMeta: hallGuestReadOnly && isGuestReadEnabled() ? 'index, follow' : ''
    });
  } catch (error) {
    next(error);
  }
});

app.get('/gostinaya/members', async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    try {
        const members = await GuestRepository.listMembers();

        res.render('members/index', {
            title: 'Участники / Members',
            members
        });
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/member/:id', async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    try {
        const member = await GuestRepository.findPublicById(req.params.id);

        if (!member) {
            return res.status(404).send('Участник не найден');
        }

        const activity = await GuestRepository.getPublicActivity(req.params.id);

        res.render('members/profile', {
            title: `${member.name} / Member`,
            member,
            topics: activity.topics,
            messages: activity.messages
        });
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/profile', async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    try {
        const guest = await GuestRepository.findById(req.session.guest.id);

        if (!guest) {
            return req.session.destroy(() => {
                res.redirect('/gostinaya/login');
            });
        }

        res.render('profile/index', {
            title: 'Мой профиль / My Profile',
            guest,
            saved: req.query.saved === '1'
        });
    } catch (error) {
        next(error);
    }
});

app.post('/gostinaya/profile', async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    const name = String(req.body.name || '').trim().slice(0, 80);
    const location = String(req.body.location || '').trim().slice(0, 120);
    const bio = String(req.body.bio || '').trim().slice(0, 1000);
    const language = req.body.language === 'en' ? 'en' : 'ru';

    if (!name) {
        return res.status(400).send('Имя обязательно');
    }

    try {
        await GuestRepository.updateProfile(req.session.guest.id, {
            name,
            location,
            bio,
            language,
            notifyReplies: req.body.notify_replies ? 1 : 0,
            notifyFollowedDiscussions:
                req.body.notify_followed_discussions ? 1 : 0,
            notifyPublications: req.body.notify_publications ? 1 : 0,
            notifyNewTopics: req.body.notify_new_topics ? 1 : 0,
            notifyProjectNews: req.body.notify_project_news ? 1 : 0,
            notifyAllArticleDiscussions:
                req.body.notify_all_article_discussions ? 1 : 0,
            notifyEmail: req.body.notify_email ? 1 : 0,
            profileCompleted: 1
        });

        req.session.guest.name = name;
        req.session.guest.language = language;

        res.redirect('/gostinaya/profile?saved=1');
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/notifications', async (req, res, next) => {
    if (!req.session?.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    try {
        const notifications =
            await NotificationRepository.listForRecipient(
                req.session.guest.id,
                50
            );

        res.render('notifications/index', {
            title: 'Уведомления',
            notifications
        });
    } catch (error) {
        next(error);
    }
});

app.post(
    '/gostinaya/notifications/read-all',
    async (req, res, next) => {
        if (!req.session?.guest?.id) {
            return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
        }

        try {
            await NotificationRepository.markAllRead(
                req.session.guest.id
            );

            res.redirect('/gostinaya/notifications');
        } catch (error) {
            next(error);
        }
    }
);

app.get('/gostinaya/notifications/:id/open', async (req, res, next) => {
    if (!req.session?.guest?.id) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    try {
        const notification = await NotificationRepository.getForRecipient(
            req.params.id,
            req.session.guest.id
        );

        if (!notification) {
            return res.status(404).send('Уведомление не найдено / Notification not found');
        }

        await NotificationRepository.markRead(
            notification.id,
            req.session.guest.id
        );

        if (!notification.topic_id) {
            return res.redirect('/gostinaya/notifications');
        }

        return res.redirect(
            `/gostinaya/topic/${notification.topic_id}` +
            (notification.message_id ? `#message-${notification.message_id}` : '')
        );
    } catch (error) {
        next(error);
    }
});

app.use('/gostinaya/moderation', moderationRouter);
app.use('/gostinaya/api/translations', translationsRouter);
app.use('/gostinaya/reports', reportPublicationRateLimit, reportsRouter);

app.post('/gostinaya/logout', (req, res, next) => {
    req.session.destroy((error) => {
        if (error) {
            return next(error);
        }

        res.clearCookie('gostinaya.sid');
        res.redirect('/gostinaya/login');
    });
});

app.get('/gostinaya/reset-password', (req, res) => {
  res.render('auth/reset-password', {
    layout: 'layouts/public',
    title: 'Новый пароль / New password',
    token: req.query.token || ''
  });
});

app.get('/gostinaya/rules', (req, res) => {
    res.render('legal/rules', {
        layout: 'layouts/public',
        title: 'Правила Гостиной / Lounge Rules'
    });
});

app.get('/gostinaya/privacy', (req, res) => {
    res.render('legal/privacy', {
        layout: 'layouts/public',
        title: 'Обработка данных / Data Processing'
    });
});

app.get('/gostinaya/login', (req, res) => {
    const returnTo = normalizeAuthReturnTo(req.query.returnTo);
    const lang = publicLanguageFromRequest(req);

    res.render('auth/login', {
        title: lang === 'en' ? 'Sign in' : 'Вход',
        layout: 'layouts/public',
        returnTo,
        lang
    });
});

app.get(
    '/gostinaya/article/:ghostPostId',
    articleDiscussionRedirect
);

app.post('/gostinaya/topic/:id/messages', messagePublicationRateLimit, async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect('/gostinaya/login');
    }

    const body = String(req.body.body || '').trim().slice(0, 5000);
    const parentMessageId = req.body.parent_message_id
        ? Number(req.body.parent_message_id)
        : null;

    if (!body) {
        return res.status(400).send('Сообщение не может быть пустым');
    }

    try {
        const topic = await DiscussionRepository.getTopic(req.params.id);

        if (!topic) {
            return res.status(404).send('Тема не найдена');
        }

        if (topic.closed) {
            return res.status(403).send('Тема закрыта');
        }

        let parentMessage = null;

        if (parentMessageId) {
            parentMessage =
                await DiscussionRepository.getMessage(parentMessageId);

            if (
                !parentMessage ||
                Number(parentMessage.topic_id) !== Number(topic.id)
            ) {
                return res.status(400).send(
                    'Некорректное сообщение для ответа'
                );
            }
        }

        const createdMessage =
            await DiscussionRepository.createMessage(
                topic.id,
                req.session.guest.id,
                body,
                parentMessageId
            );

        try {
            await NotificationService.notifyMessage({
                topic,
                messageId: createdMessage.lastID,
                body,
                actor: req.session.guest,
                parentAuthorId: parentMessage?.author_id || null
            });
        } catch (notificationError) {
            console.error('Message notification error:', notificationError);
        }

        res.redirect(
            `/gostinaya/topic/${topic.id}` +
            `#message-${createdMessage.lastID}`
        );
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/topic/:id', async (req, res, next) => {
    try {
        const topic = await DiscussionRepository.getTopic(req.params.id);

        if (!topic) {
            return res.status(404).send('Тема не найдена');
        }

        const topicGuestReadOnly = !req.session.guest?.id;

        // Гость читает только обсуждения статей и новости проекта;
        // темы сообщества — внутренний разговор, только для участников.
        if (topicGuestReadOnly && !(isGuestReadEnabled() && isPublicRoom(topic.room))) {
            return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
        }

        if (topicGuestReadOnly) {
            res.set('X-Robots-Tag', 'index, follow');
        }

        const [messages, articleDiscussionRaw] = await Promise.all([
            DiscussionRepository.listMessages(topic.id),
            topic.room === 'articles'
                ? ArticleDiscussionRepository.getByTopicId(topic.id)
                : Promise.resolve(null)
        ]);

        let articleDiscussion = articleDiscussionRaw;

        if (articleDiscussionRaw) {
            try {
                const articlePair = await ArticleMetadataService.getPair(
                    articleDiscussionRaw.url_ru,
                    articleDiscussionRaw.url_en
                );

                articleDiscussion = {
                    ...articleDiscussionRaw,
                    article_ru: articlePair.ru,
                    article_en: articlePair.en
                };
            } catch (error) {
                console.error(
                    'Could not load article metadata for discussion:',
                    topic.id,
                    error.message
                );
            }
        }

        if (!topicGuestReadOnly && messages.length) {
            await DiscussionRepository.markTopicRead(
                req.session.guest.id,
                topic.id,
                messages[messages.length - 1].id
            );
        }

        res.render('rooms/topic', {
            title: topic.title,
            topic,
            messages,
            articleDiscussion,
            currentUserId: req.session.guest?.id || null,
            reported: req.query.reported === '1',
            guestReadOnly: topicGuestReadOnly,
            robotsMeta: topicGuestReadOnly && isGuestReadEnabled() ? 'index, follow' : ''
        });
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/topic/:id/edit', async (req, res, next) => {
  if (!req.session.guest?.id) {
    return res.redirect('/gostinaya/login');
  }

  try {
    const topic = await DiscussionRepository.getTopic(req.params.id);

    if (!topic) {
      return res.status(404).send('Тема не найдена');
    }

    if (Number(topic.author_id) !== Number(req.session.guest.id)) {
      return res.status(403).send('Нельзя редактировать чужую тему');
    }

    res.render('topics/edit', {
      title: 'Редактировать тему',
      topic
    });
  } catch (error) {
    next(error);
  }
});

app.post('/gostinaya/topic/:id/edit', async (req, res, next) => {
  if (!req.session.guest?.id) {
    return res.redirect('/gostinaya/login');
  }

  try {
    const topic = await DiscussionRepository.getTopic(req.params.id);

    if (!topic) {
      return res.status(404).send('Тема не найдена');
    }

    if (Number(topic.author_id) !== Number(req.session.guest.id)) {
      return res.status(403).send('Нельзя редактировать чужую тему');
    }

    const title = String(req.body.title || '').trim();

    if (!title) {
      return res.status(400).send('Название темы не может быть пустым');
    }

    await DiscussionRepository.updateTopic(
      topic.id,
      req.session.guest.id,
      title
    );

    return res.redirect(`/gostinaya/topic/${topic.id}`);
  } catch (error) {
    next(error);
  }
});

app.get('/gostinaya/message/:id/edit', async (req, res, next) => {
  if (!req.session.guest?.id) {
    return res.redirect('/gostinaya/login');
  }

  try {
    const message = await DiscussionRepository.getMessage(req.params.id);

    if (!message) {
      return res.status(404).send('Сообщение не найдено');
    }

    if (Number(message.author_id) !== Number(req.session.guest.id)) {
      return res.status(403).send('Нельзя редактировать чужое сообщение');
    }

    res.render('messages/edit', {
      title: 'Редактировать сообщение',
      message
    });
  } catch (error) {
    next(error);
  }
});

app.post('/gostinaya/message/:id/edit', async (req, res, next) => {
  if (!req.session.guest?.id) {
    return res.redirect('/gostinaya/login');
  }

  try {
    const message = await DiscussionRepository.getMessage(req.params.id);

    if (!message) {
      return res.status(404).send('Сообщение не найдено');
    }

    if (Number(message.author_id) !== Number(req.session.guest.id)) {
      return res.status(403).send('Нельзя редактировать чужое сообщение');
    }

    const body = String(req.body.body || '').trim();

    if (!body) {
      return res.status(400).send('Сообщение не может быть пустым');
    }

    await DiscussionRepository.updateMessage(
      message.id,
      req.session.guest.id,
      body
    );

    return res.redirect(`/gostinaya/topic/${message.topic_id}`);
  } catch (error) {
    next(error);
  }
});

app.get('/gostinaya/:room/new', (req, res) => {
    if (!req.session.guest?.id) {
        return res.redirect('/gostinaya/login');
    }

    const roomKey = req.params.room;
    const room = rooms[roomKey];

    if (!room) {
        return res.status(404).send('Комната не найдена');
    }

    if (roomKey === 'articles') {
        return res.redirect('/gostinaya/articles');
    }

    if (roomKey === 'news' && !isModerator(req.session.guest.role)) {
        return res.status(403).send('Новости проекта публикуют администратор и модераторы');
    }

    res.render('rooms/new-topic', {
        title: roomKey === 'news' ? 'Новая новость / New Project News' : 'Новая тема / New Topic',
        roomKey,
        room
    });
});

app.post('/gostinaya/:room/new', topicPublicationRateLimit, async (req, res, next) => {
    if (!req.session.guest?.id) {
        return res.redirect('/gostinaya/login');
    }

    const roomKey = req.params.room;
    const room = rooms[roomKey];
    const isNews = roomKey === 'news';

    if (!room) {
        return res.status(404).send('Комната не найдена');
    }

    if (roomKey === 'articles') {
        return res.status(403).send('Темы обсуждения статей создаются автоматически');
    }

    if (roomKey === 'news' && !isModerator(req.session.guest.role)) {
        return res.status(403).send('Новости проекта публикуют администратор и модераторы');
    }

    let titleRu = String(req.body.title_ru || '').trim().slice(0, 160);
    let titleEn = String(req.body.title_en || '').trim().slice(0, 160);
    let bodyRu = String(req.body.body_ru || '').trim().slice(0, 5000);
    let bodyEn = String(req.body.body_en || '').trim().slice(0, 5000);

    const title = isNews
        ? String(req.body.title || titleRu || titleEn).trim().slice(0, 160)
        : String(req.body.title || '').trim().slice(0, 160);

    const body = isNews
        ? String(req.body.body || bodyRu || bodyEn).trim().slice(0, 5000)
        : String(req.body.body || '').trim().slice(0, 5000);

    if (isNews) {
        try {
            ({ titleRu, titleEn, bodyRu, bodyEn } = await NewsPublicationService.prepare({
                title: req.body.title, body: req.body.body,
                titleRu, titleEn, bodyRu, bodyEn,
                language: req.session.guest.language
            }));
        } catch (error) {
            console.error('News preparation failed:', error.message);
            const invalidInput = error.message === 'INVALID_NEWS_INPUT';
            return res.status(invalidInput ? 400 : 502).render('rooms/new-topic', {
                title: 'Новая новость / New Project News', roomKey, room,
                form: { title, body },
                error: invalidInput
                    ? 'Заполните заголовок и текст новости. / Please enter a title and news text.'
                    : 'Не удалось подготовить вторую языковую версию. Новость не опубликована. Текст сохранён в форме — попробуйте ещё раз. / Could not prepare the second language version. Nothing was published. Your text is still in the form — please try again.'
            });
        }
    } else {
        if (!title) {
            return res.status(400).send('Заголовок темы обязателен');
        }

        if (!body) {
            return res.status(400).send('Первое сообщение обязательно');
        }
    }

    try {
        const result = isNews
            ? await DiscussionRepository.createBilingualNewsTopic({
                titleRu,
                titleEn,
                bodyRu,
                bodyEn,
                authorId: req.session.guest.id
            })
            : await DiscussionRepository.createTopic(
                roomKey,
                title,
                req.session.guest.id
            );

        await DiscussionRepository.createMessage(
            result.lastID,
            req.session.guest.id,
            body
        );

        try {
            await NotificationService.notifyNewTopic({
                topicId: result.lastID,
                actor: req.session.guest,
                title,
                body,
                ...(isNews ? { titleRu, titleEn, bodyRu, bodyEn } : {}),
                room: roomKey
            });
        } catch (notificationError) {
            console.error('New topic notification error:', notificationError);
        }

        res.redirect(`/gostinaya/topic/${result.lastID}`);
    } catch (error) {
        next(error);
    }
});

app.get('/gostinaya/:room', requireGuestOrPublic, async (req, res, next) => {
    const roomKey = req.params.room;
    const room = rooms[roomKey];

    if (!room) {
        return res.status(404).send('Комната не найдена');
    }

    const roomGuestReadOnly = !req.session.guest?.id;

    if (roomGuestReadOnly && !(isGuestReadEnabled() && isPublicRoom(roomKey))) {
        return res.redirect(addReturnTo('/gostinaya/login', req.originalUrl));
    }

    if (roomGuestReadOnly) {
        res.set('X-Robots-Tag', 'index, follow');
    }

    try {
        const [topics, articleDiscussions, recentActivity] = await Promise.all([
            roomKey === 'articles'
                ? Promise.resolve([])
                : DiscussionRepository.listTopics(
                    roomKey,
                    req.session.guest?.id || 0
                ),
            roomKey === 'articles'
                ? ArticleDiscussionListService.list()
                : Promise.resolve([]),
            DiscussionRepository.getRecentActivity(10, roomGuestReadOnly ? PUBLIC_READ_ROOMS : null)
        ]);

        let enrichedArticleDiscussions = articleDiscussions;

        if (roomKey === 'articles') {
            enrichedArticleDiscussions = [];

            const batchSize = 3;

            for (let i = 0; i < articleDiscussions.length; i += batchSize) {
                const batch = articleDiscussions.slice(i, i + batchSize);

                const enrichedBatch = await Promise.all(
                    batch.map(async (discussion) => {
                        try {
                            const articlePair =
                                await ArticleMetadataService.getPair(
                                    discussion.url_ru,
                                    discussion.url_en
                                );

                            return {
                                ...discussion,
                                article_ru: articlePair.ru,
                                article_en: articlePair.en
                            };
                        } catch (error) {
                            console.error(
                                'Could not load article metadata:',
                                discussion.id,
                                error.message
                            );

                            return {
                                ...discussion,
                                article_ru: null,
                                article_en: null
                            };
                        }
                    })
                );

                enrichedArticleDiscussions.push(...enrichedBatch.filter(
                    discussion => discussion.article_ru || discussion.article_en
                ));
            }
        }

        res.render('rooms/gostinaya', {
            ...room,
            roomKey,
            canCreateTopic: !roomGuestReadOnly &&
                (roomKey === 'discussions' ||
                (roomKey === 'news' && isModerator(req.session.guest.role))),
            topics,
            articleDiscussions: enrichedArticleDiscussions,
            recentActivity,
            guestReadOnly: roomGuestReadOnly,
            robotsMeta: roomGuestReadOnly ? 'index, follow' : ''
        });
    } catch (error) {
        next(error);
    }
});

app.post('/gostinaya/api/guests/register', registrationRateLimit, (req, res) => {
    GuestController.register(req, res);
});

app.get('/gostinaya/api/session-status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ authenticated: Boolean(req.session?.guest?.id) });
});

app.post('/gostinaya/api/guests/resend-verification', verificationResendRateLimit, (req, res) => {
    GuestController.resendVerification(req, res);
});

app.post('/gostinaya/api/guests/login', loginIpRateLimit, loginCredentialRateLimit, (req, res) => {
    GuestController.login(req, res);
});

app.post(
    '/gostinaya/api/guests/request-password-reset',
    passwordResetRequestIpRateLimit,
    passwordResetRequestEmailRateLimit,
    (req, res) => {
        GuestController.requestPasswordReset(req, res);
    }
);

app.post('/gostinaya/api/guests/reset-password', passwordResetCompletionRateLimit, async (req, res) => {
    try {
        const token = String(req.body.token || '').trim();
        const password = String(req.body.password || '');

        if (!token || password.length < 8) {
            return res.status(400).json({
                message: 'Пароль должен содержать не менее 8 символов / Password must be at least 8 characters'
            });
        }

        const changed = await PasswordResetService.reset(token, password);

        if (!changed) {
            return res.status(400).json({
                message: 'Ссылка недействительна или истекла / Link is invalid or expired'
            });
        }

        return res.json({
            success: true,
            message: 'Пароль изменён / Password changed'
        });
    } catch (error) {
        console.error(error);

        return res.status(500).json({
            message: 'Не удалось изменить пароль / Could not change password'
        });
    }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Gostinaya app is running on http://127.0.0.1:${PORT}`);
});
