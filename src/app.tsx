import { route } from './router';
import { ImportPlan } from './screens/ImportPlan';
import { FirstRun } from './screens/FirstRun';
import { Summary } from './screens/Summary';
import { Programs } from './screens/Programs';
import { Machine } from './screens/Machine';
import { Calibrate } from './screens/Calibrate';
import { PinGate } from './ui/PinGate';
import { DeviceScreen } from './screens/DeviceScreen';
import { Guide } from './screens/Guide';
import { History } from './screens/History';
import { Home } from './screens/Home';
import { LiveSession } from './screens/LiveSession';
import { Report } from './screens/Report';
import { SessionDone } from './screens/SessionDone';
import { SessionSetup } from './screens/SessionSetup';
import { Settings } from './screens/Settings';
import { SimpleApp } from './screens/Simple';
import { TherapistDashboard } from './screens/Therapist';
import { settingsStore } from './store/settings';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { Shell } from './ui/Shell';

function Screen() {
  switch (route.value) {
    case 'home':
      return settingsStore.settings.value.role === 'therapist' ? <TherapistDashboard /> : <Home />;
    case 'device':
      return <DeviceScreen />;
    case 'history':
      return <History />;
    case 'settings':
      return <Settings />;
    case 'setup':
      return <SessionSetup />;
    case 'live':
      return <LiveSession />;
    case 'done':
      return <SessionDone />;
    case 'report':
      return <Report />;
    case 'guide':
      return <Guide />;
    case 'import':
      return <ImportPlan />;
    case 'summary':
      return <Summary />;
    case 'programs':
    case 'program':
      return <Programs />;
    case 'machine':
      return <Machine />;
    case 'calibrate':
      return <Calibrate />;
  }
}

export function App() {
  if (!settingsStore.settings.value.languageChosen) return <FirstRun />;
  if (settingsStore.settings.value.simpleMode && route.value !== 'report' && route.value !== 'summary') return <SimpleApp />;
  return (
    <Shell>
      <ErrorBoundary resetKey={route.value}>
        <Screen />
      </ErrorBoundary>
      <PinGate />
    </Shell>
  );
}
