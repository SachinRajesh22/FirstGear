import { Navigate, Route, Routes } from 'react-router-dom'; import { StaffShell } from './shell';
import { useAuth } from './auth';
import Landing from './pages/Landing'; import Login from './pages/Login'; import Dashboard from './pages/Dashboard'; import Schedule from './pages/Schedule'; import Enquiries from './pages/Enquiries';
import Learners from './pages/Learners'; import LearnerDetail from './pages/LearnerDetail'; import Licences from './pages/Licences'; import Fleet from './pages/Fleet'; import Team from './pages/Team'; import Courses from './pages/Courses'; import Billing from './pages/Billing';
import AutoSchedule from './pages/AutoSchedule'; import Messages from './pages/Messages'; import Finance from './pages/Finance'; import Operations from './pages/Operations'; import Portal from './pages/Portal'; import InstructorApp from './pages/InstructorApp'; import InvoiceView from './pages/InvoiceView';

function Gate({ roles, children }: { roles: string[]; children: React.ReactNode }) {
  const { user } = useAuth(); if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.role)) return <Navigate to={home(user.role)} replace />; return <>{children}</>;
}
export const home = (role: string) => role === 'admin' || role === 'staff' ? '/app' : role === 'instructor' ? '/instructor' : '/me';
export default function App() {
  return <Routes>
    <Route path="/" element={<Landing />} /><Route path="/login" element={<Login />} />
    <Route path="/app" element={<Gate roles={['admin', 'staff']}><StaffShell /></Gate>}>
      <Route index element={<Dashboard />} /><Route path="schedule" element={<Schedule />} /><Route path="planner" element={<AutoSchedule />} /><Route path="messages" element={<Messages />} /><Route path="finance" element={<Finance />} /><Route path="operations" element={<Operations />} /><Route path="enquiries" element={<Enquiries />} />
      <Route path="learners" element={<Learners />} /><Route path="learners/:id" element={<LearnerDetail />} /><Route path="licences" element={<Licences />} />
      <Route path="fleet" element={<Fleet />} /><Route path="team" element={<Team />} /><Route path="courses" element={<Courses />} /><Route path="billing" element={<Billing />} /><Route path="invoice/:id" element={<InvoiceView />} />
    </Route>
    <Route path="/instructor" element={<Gate roles={['instructor']}><InstructorApp /></Gate>} />
    <Route path="/me" element={<Gate roles={['learner', 'parent']}><Portal /></Gate>} />
    <Route path="/me/invoice/:id" element={<Gate roles={['learner', 'parent']}><InvoiceView /></Gate>} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}


