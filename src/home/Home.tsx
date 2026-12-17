import { useEffect, useState } from 'react'

import { t } from '../platform/i18n'
import { listProjects, type ProjectEntry } from '../canvas/projects'
import { SubjectLibrary } from '../library/ui/SubjectLibrary'
import { Features, ModelTiles, newProject } from './HomeFeatures'
import { ProjectsView } from './HomeProjects'
import { backToComfyUI } from '../platform/comfyHome'
import { IconAudio, IconBack, IconChevronRight, IconImage, IconLogo, IconPerson, IconPlus, IconScissors, IconScript, IconText, IconVideo } from '../ui/icons'
import { ProjectCard } from './ProjectCard'
import { Toast } from '../ui/Toast'
import { LanguageNav } from '../ui/LanguageMenu'
import { AgentSettingsNav } from '../ui/AgentSettingsLink'
import '../styles/canvas.css'

type View = 'home' | 'projects' | 'library'

const QUICK: [string, typeof IconImage][] = [['video', IconVideo], ['image', IconImage], ['audio', IconAudio], ['script', IconScript], ['edit', IconScissors]]

const RECENT = 4

export function Home() {
  const [view, setViewState] = useState<View>(() => (new URL(location.href).searchParams.get('view') as View) ?? 'home')
  const setView = (v: View) => {
    const url = new URL(location.href)
    if (v === 'home') url.searchParams.delete('view')
    else url.searchParams.set('view', v)
    history.replaceState(null, '', url)
    setViewState(v)
  }
  const [projects, setProjects] = useState<ProjectEntry[] | null>(null)
  useEffect(() => { void listProjects().then(setProjects) }, [])
  const refresh = () => void listProjects().then(setProjects)
  const nav: [View, string, typeof IconImage][] = [
    ['home', t('home.nav.home'), IconLogo],
    ['projects', t('home.nav.projects'), IconText],
    ['library', t('home.nav.library'), IconPerson],
  ]
  return (
    <div className="cr-home-shell">
      <aside className="cr-home-side">
        <div className="cr-home-brand"><IconLogo size={24} /><span>ComfyReel</span></div>
        {nav.map(([v, label, Icon]) => (
          <button key={v} className={`cr-home-nav${view === v ? ' is-active' : ''}`} onClick={() => setView(v)}><Icon size={18} />{label}</button>
        ))}
        <div className="cr-home-section">{t('home.nav.create')}</div>
        <button className="cr-home-nav" onClick={() => newProject()}><IconPlus size={18} />{t('home.newCanvas')}</button>
        <AgentSettingsNav />
        <LanguageNav />
        <button className="cr-home-nav cr-home-back" onClick={() => void backToComfyUI()}><IconBack size={18} />{t('home.backToComfyUI')}</button>
      </aside>
      <main className="cr-home">
        {view === 'home' && (
          <>
            <button className="cr-home-new" onClick={() => newProject()}>
              <span className="cr-home-new-btn"><IconPlus size={28} /></span>
              <span>{t('home.newCanvas')}</span>
            </button>
            <div className="cr-home-quick">
              <ModelTiles />
              {QUICK.map(([kind, Icon]) => (
                <button key={kind} onClick={() => newProject(kind)}><span><Icon size={26} /></span>{t(`quick.${kind}`)}</button>
              ))}
            </div>
            {projects?.length !== 0 && (
              <>
                <div className="cr-home-head-row">
                  <h2>{t('home.recent')}</h2>
                  <button className="cr-home-all" onClick={() => setView('projects')}>{t('home.viewAll')}<IconChevronRight /></button>
                </div>
                <div className="cr-home-list">
                  {projects?.slice(0, RECENT).map((p) => <ProjectCard key={p.id} p={p} onChanged={refresh} />)
                    ?? Array.from({ length: RECENT }, (_, i) => (
                      <div key={i} className="cr-home-card cr-skeleton">
                        <div className="cr-home-cover" />
                        <div className="cr-home-meta"><b /><span /></div>
                      </div>
                    ))}
                </div>
              </>
            )}
            <Features />
          </>
        )}
        {view === 'projects' && <ProjectsView projects={projects} onBack={() => setView('home')} onChanged={refresh} />}
        {view === 'library' && <><h2>{t('side.library')}</h2><SubjectLibrary builtins /></>}
        <Toast />
      </main>
    </div>
  )
}
