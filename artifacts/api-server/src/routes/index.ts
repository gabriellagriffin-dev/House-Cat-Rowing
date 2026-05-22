import { Router, type IRouter } from "express";
import healthRouter from "./health";
import usersRouter from "./users";
import teamsRouter from "./teams";
import sessionsRouter from "./sessions";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/users", usersRouter);
router.use("/teams", teamsRouter);
router.use("/sessions", sessionsRouter);

export default router;
