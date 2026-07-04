import { Router, type IRouter } from "express";
import healthRouter from "./health";
import proveRouter from "./prove";
import aspRouter from "./asp";
import exportRouter from "./export";
import vaspRouter from "./vasp";
import demoRouter from "./demo";
import regulatorRouter from "./regulator";
import issuerRouter from "./issuer";
import nettingRouter from "./netting";
import rwaRouter from "./rwa";

const router: IRouter = Router();

router.use(healthRouter);
router.use(proveRouter);
router.use(aspRouter);
router.use(exportRouter);
router.use(vaspRouter);
router.use(demoRouter);
router.use(regulatorRouter);
router.use(issuerRouter);
router.use(nettingRouter);
router.use(rwaRouter);

export default router;
