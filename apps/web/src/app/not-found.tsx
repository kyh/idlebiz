import { Cta } from "#/app/cta.tsx";
import { StatusPage } from "#/app/status-page.tsx";

const NotFound = () => (
  <StatusPage
    code="404"
    title="Page not found"
    description="The page you're looking for doesn't exist or has moved."
    action={<Cta href="/">Back home</Cta>}
  />
);

export default NotFound;
