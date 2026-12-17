import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { motsAEviter, type PreferenceTheme, Theme } from '@empreinte-studio/angular/core';
import { EMenu, type ElementMenu } from '@empreinte-studio/angular/menu';
import { FAILURE_REPORTS, voiceIssues } from '../../chore/constants/messages.constante';
import { AnnoncesStore } from '../../chore/stores/annonces.store';
import { ObjectiveStore } from '../../chore/stores/objective.store';
import { SessionStore, type UserViewModel } from '../../chore/stores/session.store';
import type { ApiRole } from '../../chore/api/api.models';
import { CHOSEN_SUFFIX, LOGOUT, LOGOUT_LABEL, type Setting, Shell, THEME_ANNOUNCEMENTS, THEME_CHOICES } from './shell';
import { present } from '../../testing/present';

/** Une page de la coque, qui lit ObjectiveStore comme le font les vrais écrans. */
@Component({ template: '<p>Page des objectifs</p>' })
class HomeStub {
  readonly store = inject(ObjectiveStore);
}

/** Une page de la coque hors des objectifs. */
@Component({ template: '<p>Une autre page</p>' })
class OtherStub {}

@Component({ template: '<p>Page d’un objectif</p>' })
class ObjectiveStub {}

const LEA: UserViewModel = { id: 'u-1', name: 'Léa', email: 'lea@exemple.fr' };
const objectiveStoreStub = { stub: 'ObjectiveStore simulé' };

describe('Shell', () => {
  let announce: ReturnType<typeof vi.fn>;
  let currentUser: ReturnType<typeof signal<UserViewModel | null>>;
  let roles: ReturnType<typeof signal<readonly ApiRole[]>>;
  let logout: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      /* stockage indisponible : le thème part de la configuration */
    }
    document.documentElement.removeAttribute('data-theme');
    announce = vi.fn().mockResolvedValue(undefined);
    currentUser = signal<UserViewModel | null>(LEA);
    roles = signal<readonly ApiRole[]>(['standard']);
    logout = vi.fn(async () => undefined);

    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: '',
            component: Shell,
            children: [
              { path: '', pathMatch: 'full', component: HomeStub },
              { path: 'autre', component: OtherStub },
              { path: 'objectifs/nouveau', component: ObjectiveStub },
              { path: 'objectifs/:id', component: ObjectiveStub },
              { path: 'objectifs/:id/akari', component: ObjectiveStub, data: { fitsWindow: true } },
            ],
          },
        ]),
        { provide: SessionStore, useValue: { currentUser, roles, logout } },
        { provide: LiveAnnouncer, useValue: { announce } },
      ],
    });
    // La vraie coque fournit le vrai ObjectiveStore ; ici, un store simulé (aucune infrastructure).
    TestBed.overrideComponent(Shell, { set: { providers: [{ provide: ObjectiveStore, useValue: objectiveStoreStub }] } });
  });

  async function open(url = '/') {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    return harness;
  }

  const shellOf = (harness: RouterTestingHarness) => harness.fixture.nativeElement.querySelector('app-shell') as HTMLElement;
  const navLink = (root: HTMLElement, label: string) =>
    present(
      [...root.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Navigation principale"] a[href]')].find(
        (a) => a.textContent?.trim() === label,
      ),
      `l'entrée « ${label} »`,
    );
  const menus = (harness: RouterTestingHarness) =>
    harness.fixture.debugElement.queryAll(By.directive(EMenu)).map((d) => d.componentInstance as EMenu<Setting>);
  /** Les libellés des entrées d'un menu, sans ses séparateurs. */
  const labels = (entries: readonly unknown[]) =>
    (entries as Partial<ElementMenu<Setting>>[]).flatMap((e) => (typeof e.libelle === 'string' ? [e.libelle] : []));
  /** Les libellés des thèmes : ce qui précède le séparateur. */
  const themeLabels = (entries: readonly unknown[]) => labels(entries).filter((label) => label !== LOGOUT_LABEL);

  describe('la navigation', () => {
    it('affiche la marque « Apex » et une entrée, Objectifs, avec son icône (la matrice attend l’API)', async () => {
      const root = shellOf(await open());
      const marque = present(root.querySelector<HTMLAnchorElement>('nav a.brand'), 'la marque');
      expect(marque.textContent?.trim()).toBe('Apex');
      expect(marque.getAttribute('href')).toBe('/');

      const links = [...root.querySelectorAll<HTMLAnchorElement>('ul a')];
      expect(links.map((a) => a.textContent?.trim())).toEqual(['Objectifs']);
      expect(links.map((a) => a.getAttribute('href'))).toEqual(['/']);
      for (const link of links) expect(link.querySelector('e-icone svg')).not.toBeNull();
      // Le libellé est dans une balise d'Apex, que shell.css cache sous 760px (le nom du lien reste).
      expect(links.map((a) => a.querySelector('.link-label')?.textContent)).toEqual(['Objectifs']);
      expect(root.textContent).not.toContain('Focus');
      expect(root.textContent).not.toContain('Matrice');
    });

    it('pose la corne (aria-current="page") sur Objectifs à l’accueil', async () => {
      const root = shellOf(await open('/'));
      expect(navLink(root, 'Objectifs').getAttribute('aria-current')).toBe('page');
    });

    it('ne pose pas la corne sur Objectifs hors des objectifs (« / » est exact)', async () => {
      const harness = await open('/');
      await harness.navigateByUrl('/autre');
      harness.detectChanges();
      expect(navLink(shellOf(harness), 'Objectifs').hasAttribute('aria-current')).toBe(false);
    });

    it.each(['/objectifs/nouveau', '/objectifs/42', '/objectifs/42/akari?etape=7'])(
      'garde Objectifs comme entrée courante sur %s (maquettes Arête et Akari)',
      async (url) => {
        const root = shellOf(await open(url));
        expect(navLink(root, 'Objectifs').getAttribute('aria-current')).toBe('page');
      },
    );

    it('n’affiche aucun sceau : la coque laisse le sien à l’écran', async () => {
      const root = shellOf(await open());
      expect(root.querySelectorAll('.e-btn--sceau, e-sceau').length).toBe(0);
    });
  });

  describe('la personne, en bas de la navigation', () => {
    it('montre l’initiale et le nom', async () => {
      const root = shellOf(await open());
      const initial = present(root.querySelector('.nav-bottom e-initiale'), "l'initiale");
      expect(initial.textContent?.trim()).toBe('L');
      expect(initial.getAttribute('aria-hidden')).toBe('true');
      expect(present(root.querySelector('.nav-bottom'), 'le bas de la navigation').textContent).toContain('Léa');
    });

    it('prend l’adresse quand le nom manque, et met l’initiale en capitale', async () => {
      currentUser.set({ id: 'u-2', name: '  ', email: 'élise@exemple.fr' });
      const root = shellOf(await open());
      expect(present(root.querySelector('.nav-bottom e-initiale'), "l'initiale").textContent?.trim()).toBe('É');
      expect(present(root.querySelector('.nav-bottom'), 'le bas de la navigation').textContent).toContain('élise@exemple.fr');
    });

    it('coupe une adresse longue sans élargir la navigation (grille minmax(0, 1fr) autour du texte)', async () => {
      currentUser.set({ id: 'u-3', name: '', email: 'une.adresse.vraiment.longue@exemple-de-domaine.fr' });
      const root = shellOf(await open());
      const text = present(root.querySelector('.nav-bottom .ds-truncate'), "le nom ou l'adresse");
      expect(text.textContent?.trim()).toBe('une.adresse.vraiment.longue@exemple-de-domaine.fr');
      // Mesuré dans Chrome : sans la grille, la navigation passait de 232 à 350px pour une adresse de 25 lettres.
      expect(present(text.parentElement, 'son conteneur').matches('.ds-grid.ds-grow')).toBe(true);
    });

    it('ne dessine pas d’initiale vide sans session', async () => {
      currentUser.set(null);
      const root = shellOf(await open());
      expect(present(root.querySelector<HTMLElement>('e-initiale'), "l'initiale").hidden).toBe(true);
    });

    const accountOf = (root: HTMLElement) => root.querySelector<HTMLElement>('.nav-bottom .person .repere');

    it('écrit le type du compte sous le nom, en repère à l’encre douce, sur une ligne à lui', async () => {
      const root = shellOf(await open());
      const account = present(accountOf(root), 'le type du compte');
      expect(account.textContent?.trim()).toBe('Compte standard');
      expect(account.classList).toContain('ds-muted');
      // Mesuré dans Chrome : dans la colonne du nom (68px), « Compte standard » (135px en repère) était coupé
      // après « Compte ». Il vient après la rangée (initiale, nom, réglages) et passe à la ligne (.account).
      const person = present(root.querySelector('.nav-bottom .person'), 'la personne');
      expect(account.parentElement).toBe(person);
      expect(person.lastElementChild).toBe(account);
      expect(account.previousElementSibling?.matches('e-menu')).toBe(true);
      expect(account.matches('.account.ds-truncate')).toBe(true);
      // Le nom garde sa propre colonne : une adresse longue reste coupée.
      const name = present(root.querySelector('.nav-bottom .detail.ds-truncate'), 'le nom');
      expect(name.textContent?.trim()).toBe('Léa');
      expect(present(name.parentElement, 'son conteneur').children).toHaveLength(1);
    });

    it.each<[ApiRole[], string]>([
      [['standard', 'premium'], 'Compte premium'],
      [['standard', 'admin'], 'Compte admin'],
      [['premium'], 'Compte premium'],
    ])('dit le rôle le plus étendu du compte : %j → « %s »', async (held, label) => {
      roles.set(held);
      const root = shellOf(await open());
      expect(accountOf(root)?.textContent?.trim()).toBe(label);
    });

    it('suit la session : un passage premium se lit dès qu’elle est renouvelée', async () => {
      const harness = await open();
      const root = shellOf(harness);
      expect(accountOf(root)?.textContent?.trim()).toBe('Compte standard');

      roles.set(['standard', 'premium']);
      harness.detectChanges();
      expect(accountOf(root)?.textContent?.trim()).toBe('Compte premium');
    });

    it('n’écrit rien sans rôle connu (session gardée avant les rôles, rôles retirés)', async () => {
      roles.set([]);
      const root = shellOf(await open());
      expect(accountOf(root)).toBeNull();
      expect(present(root.querySelector('.nav-bottom'), 'le bas de la navigation').textContent).not.toContain('Compte');
    });

    it('ne ferme ni n’ouvre rien d’après le rôle : la navigation et les réglages sont les mêmes pour tous', async () => {
      const harness = await open();
      const entries = (held: ApiRole[]) => {
        roles.set(held);
        harness.detectChanges();
        return {
          links: [...shellOf(harness).querySelectorAll('ul a')].map((a) => a.textContent?.trim()),
          settings: labels(menus(harness)[0].entrees()),
        };
      };
      const admin = entries(['standard', 'admin']);
      expect(admin.links).toEqual(['Objectifs']);
      expect(entries(['standard'])).toEqual(admin);
      expect(entries([])).toEqual(admin);
    });
  });

  describe('les réglages', () => {
    it('propose un menu « Réglages » dans le bas de la navigation, et un autre pour le mobile', async () => {
      const harness = await open();
      const root = shellOf(harness);
      const found = menus(harness);
      expect(found.length).toBe(2);
      for (const menu of found) {
        expect(menu.libelle()).toBe('Réglages');
        expect(menu.icone()).toBe('reglages');
      }
      expect(root.querySelector('.nav-bottom e-menu')).not.toBeNull();
      // Le bas de la navigation disparaît sous 760px : le second menu est dans la navigation, enveloppé dans .ds-show-mobile.
      expect(root.querySelector('nav > .ds-show-mobile > e-menu')).not.toBeNull();
      expect(root.querySelector('.ds-show-mobile .nav-bottom')).toBeNull();
    });

    it('dit quelle entrée est retenue : Jour au premier lancement', async () => {
      const [menu] = menus(await open());
      expect(themeLabels(menu.entrees())).toEqual(['Thème Jour · choisi', 'Thème Nuit', "Comme l'appareil"]);
      const chosen = (menu.entrees() as ElementMenu<PreferenceTheme>[]).filter((e) => e.icone === 'coche');
      expect(chosen.map((e) => e.valeur)).toEqual(['jour']);
    });

    it('passe en Nuit au choix « Thème Nuit », l’annonce, et l’entrée retenue suit', async () => {
      const harness = await open();
      const [desktop, mobile] = menus(harness);
      desktop.choix.emit('nuit');
      harness.detectChanges();
      TestBed.tick();

      const theme = TestBed.inject(Theme);
      expect(theme.preference()).toBe('nuit');
      expect(document.documentElement.getAttribute('data-theme')).toBe('nuit');
      expect(announce).toHaveBeenCalledWith('Thème Nuit choisi.', 'polite');
      expect(themeLabels(desktop.entrees())).toEqual(['Thème Jour', 'Thème Nuit · choisi', "Comme l'appareil"]);
      expect(themeLabels(mobile.entrees())).toEqual(['Thème Jour', 'Thème Nuit · choisi', "Comme l'appareil"]);
      expect(logout).not.toHaveBeenCalled();
    });

    it('suit l’appareil au choix « Comme l’appareil », depuis le menu mobile', async () => {
      const harness = await open();
      const [, mobile] = menus(harness);
      mobile.choix.emit('systeme');
      harness.detectChanges();
      expect(TestBed.inject(Theme).preference()).toBe('systeme');
      expect(announce).toHaveBeenCalledWith('Le thème suit ton appareil.', 'polite');
      expect(themeLabels(mobile.entrees())).toEqual(['Thème Jour', 'Thème Nuit', "Comme l'appareil · choisi"]);
    });

    it('déplie le menu au clic et applique l’entrée choisie', async () => {
      const harness = await open();
      const trigger = present(
        shellOf(harness).querySelector<HTMLButtonElement>('.nav-bottom e-menu button[aria-label="Réglages"]'),
        'le bouton « Réglages »',
      );
      trigger.click();
      harness.detectChanges();
      await harness.fixture.whenStable();

      const items = [...document.querySelectorAll<HTMLElement>('.e-menu__element')];
      expect(items.map((i) => i.textContent?.trim())).toEqual(['Thème Jour · choisi', 'Thème Nuit', "Comme l'appareil", 'Me déconnecter']);
      items[1].click();
      harness.detectChanges();
      expect(TestBed.inject(Theme).preference()).toBe('nuit');
    });
  });

  describe('la déconnexion', () => {
    it('est la dernière entrée de « Réglages », après un séparateur, dans le bas de la navigation comme sur mobile', async () => {
      const found = menus(await open());
      expect(found).toHaveLength(2);
      for (const menu of found) {
        const entries = menu.entrees();
        expect(entries.at(-2)).toEqual({ separateur: true });
        expect(entries.at(-1)).toEqual({ valeur: LOGOUT, libelle: 'Me déconnecter' });
        // Un seul séparateur : les thèmes d'un côté, la sortie de l'autre.
        expect(entries.filter((entry) => 'separateur' in entry)).toHaveLength(1);
      }
      expect(LOGOUT_LABEL).toBe('Me déconnecter');
    });

    it('« Me déconnecter » confie la sortie à SessionStore, sans toucher au thème', async () => {
      const harness = await open();
      const [desktop] = menus(harness);
      desktop.choix.emit(LOGOUT);
      harness.detectChanges();

      expect(logout).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(Theme).preference()).toBe('jour');
      // La coque n'annonce rien elle-même : SessionStore le fait une fois la session fermée.
      expect(announce).not.toHaveBeenCalled();
    });

    it('depuis le menu mobile aussi (sous 760px, le bas de la navigation n’est pas affiché)', async () => {
      const harness = await open();
      const [, mobile] = menus(harness);
      mobile.choix.emit(LOGOUT);
      expect(logout).toHaveBeenCalledTimes(1);
    });

    it('au clic : le menu se déplie, un filet sépare la sortie des thèmes, et l’entrée déconnecte', async () => {
      const harness = await open();
      const trigger = present(
        shellOf(harness).querySelector<HTMLButtonElement>('.nav-bottom e-menu button[aria-label="Réglages"]'),
        'le bouton « Réglages »',
      );
      trigger.click();
      harness.detectChanges();
      await harness.fixture.whenStable();

      const menu = present(document.querySelector<HTMLElement>('.e-menu'), 'le menu déplié');
      const rows = [...menu.children];
      const separator = present(menu.querySelector('.e-menu__separateur'), 'le séparateur');
      const entry = present(
        [...menu.querySelectorAll<HTMLElement>('.e-menu__element')].find((item) => item.textContent?.trim() === 'Me déconnecter'),
        "l'entrée « Me déconnecter »",
      );
      expect(rows.indexOf(separator)).toBe(rows.length - 2);
      expect(rows.indexOf(entry)).toBe(rows.length - 1);
      // Une entrée comme les autres : ni sceau, ni encre douce, ni icône.
      expect(entry.querySelector('e-icone, svg')).toBeNull();

      entry.click();
      harness.detectChanges();
      expect(logout).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(Theme).preference()).toBe('jour');
    });
  });

  describe('le lien d’évitement', () => {
    it('est le premier élément de la coque et vise la page courante, pas l’accueil', async () => {
      const root = shellOf(await open('/autre'));
      const skip = root.firstElementChild as HTMLAnchorElement;
      expect(skip.matches('a.e-lien-evitement')).toBe(true);
      expect(skip.textContent?.trim()).toBe('Aller au contenu');
      expect(skip.getAttribute('href')).toBe('/autre#contenu');
      expect(skip.getAttribute('href')).not.toBe('/#contenu');
    });

    it('garde les paramètres de la page (?etape=…)', async () => {
      const root = shellOf(await open('/objectifs/42/akari?etape=7'));
      expect(present(root.querySelector('a.e-lien-evitement'), "le lien d'évitement").getAttribute('href')).toBe('/objectifs/42/akari?etape=7#contenu');
    });

    it('donne le focus au contenu et reste sur la page', async () => {
      const harness = await open('/autre');
      const root = shellOf(harness);
      present(root.querySelector<HTMLAnchorElement>('a.e-lien-evitement'), "le lien d'évitement").click();
      await harness.fixture.whenStable();
      harness.detectChanges();

      const main = present(root.querySelector<HTMLElement>('main#contenu'), 'main#contenu');
      expect(main.getAttribute('tabindex')).toBe('-1');
      expect(document.activeElement).toBe(main);
      const router = TestBed.inject(Router);
      expect(router.url).toBe('/autre#contenu');
      expect(root.textContent).toContain('Une autre page');
    });
  });

  describe('le contenu', () => {
    it('rend la page dans le contenu de la coque, sans note quand tout va bien', async () => {
      const root = shellOf(await open());
      const content = present(root.querySelector('main .content'), 'le contenu de la coque');
      expect(content.textContent).toContain('Page des objectifs');
      expect(root.querySelector('aside[eNote]')).toBeNull();
    });

    it('fournit ObjectiveStore aux écrans de la coque', async () => {
      const harness = await open();
      const page = harness.fixture.debugElement.query(By.directive(HomeStub)).componentInstance as HomeStub;
      expect(page.store).toBe(objectiveStoreStub);
    });

    it('affiche un signalement en haut du contenu, signé Akari, jusqu’à « Compris »', async () => {
      const harness = await open();
      const annonces = TestBed.inject(AnnoncesStore);
      annonces.signaler(FAILURE_REPORTS.editTask);
      harness.detectChanges();

      const root = shellOf(harness);
      const content = present(root.querySelector('main .content'), 'le contenu de la coque');
      const note = present(content.querySelector('aside[eNote]'), 'la note');
      expect(note).not.toBeNull();
      expect(content.firstElementChild).toBe(note);
      expect(present(note.querySelector('.e-note__qui'), 'la signature').textContent?.trim()).toBe('Akari');
      expect(note.getAttribute('aria-label')).toBe("Message d'Akari");
      expect(note.textContent).toContain(FAILURE_REPORTS.editTask);

      const understood = present([...note.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Compris'), '« Compris »');
      understood.focus();
      understood.click();
      harness.detectChanges();
      expect(annonces.signalement()).toBeNull();
      expect(root.querySelector('aside[eNote]')).toBeNull();
      expect(content.textContent).toContain('Page des objectifs');
      // Le bouton a disparu avec la note : le focus passe au contenu, pas au document.
      expect(document.activeElement).toBe(root.querySelector('main#contenu'));
    });

    it('passe la hauteur de la fenêtre à une page qui y tient (data.fitsWindow), et seulement à elle', async () => {
      const harness = await open('/objectifs/semi/akari');
      const shell = present(shellOf(harness).querySelector<HTMLElement>('.shell'), 'la coque');
      expect(shell.classList).toContain('fits-window');
      // La page est rendue dans .outlet, qui lui passe la hauteur qui reste sous la note (shell.css).
      expect(shellOf(harness).querySelector('main .content > .outlet')?.textContent).toContain('Page d’un objectif');

      await harness.navigateByUrl('/objectifs/semi');
      harness.detectChanges();
      expect(shell.classList).not.toContain('fits-window');
    });

    it('place la note avant la page', async () => {
      const harness = await open();
      TestBed.inject(AnnoncesStore).signaler(FAILURE_REPORTS.loadObjectives);
      harness.detectChanges();
      const note = present(shellOf(harness).querySelector('aside[eNote]'), 'la note');
      const page: HTMLElement = harness.fixture.debugElement.query(By.directive(HomeStub)).nativeElement;
      expect(note.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(note.contains(page)).toBe(false);
    });
  });

  describe('le changement de page', () => {
    it('ne prend pas le focus à l’ouverture de la première page', async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      const root = shellOf(await open('/'));
      expect(document.activeElement).not.toBe(root.querySelector('main#contenu'));
    });

    it('donne le focus au contenu quand ce qui a mené à la page est parti avec l’ancienne', async () => {
      const harness = await open('/');
      // « Ouvrir », un fil d'Ariane… : le lien disparaît avec la page, le focus tombe sur le document.
      (document.activeElement as HTMLElement | null)?.blur();
      await harness.navigateByUrl('/objectifs/42');
      harness.detectChanges();
      await harness.fixture.whenStable();
      expect(document.activeElement).toBe(shellOf(harness).querySelector('main#contenu'));
    });

    it('laisse le focus sur une entrée de la navigation, qui reste à l’écran', async () => {
      const harness = await open('/autre');
      const objectifs = navLink(shellOf(harness), 'Objectifs');
      objectifs.focus();
      await harness.navigateByUrl('/');
      harness.detectChanges();
      await harness.fixture.whenStable();
      expect(document.activeElement).toBe(objectifs);
    });

    it('ne bouge pas quand seuls la requête ou le fragment changent', async () => {
      const harness = await open('/objectifs/42/akari?etape=7');
      (document.activeElement as HTMLElement | null)?.blur();
      await harness.navigateByUrl('/objectifs/42/akari?etape=8');
      harness.detectChanges();
      await harness.fixture.whenStable();
      expect(document.activeElement).not.toBe(shellOf(harness).querySelector('main#contenu'));
    });
  });

  describe('la voix', () => {
    it('ne contient aucun mot hors de la voix d’Empreinte', async () => {
      const harness = await open();
      TestBed.inject(AnnoncesStore).signaler(FAILURE_REPORTS.editTask);
      harness.detectChanges();
      const root = shellOf(harness);
      const [menu] = menus(harness);

      const texts = [
        root.textContent ?? '',
        ...[...root.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label') ?? ''),
        ...labels(menu.entrees()),
        ...THEME_CHOICES.map((c) => c.libelle + CHOSEN_SUFFIX),
        ...Object.values(THEME_ANNOUNCEMENTS),
      ];
      for (const text of texts) {
        expect(motsAEviter(text), text).toEqual([]);
        expect(voiceIssues(text), text).toEqual([]);
      }
    });
  });
});
