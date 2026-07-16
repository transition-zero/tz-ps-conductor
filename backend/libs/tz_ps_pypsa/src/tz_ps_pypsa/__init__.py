from tz_ps_dw_models.framework import Framework

from tz_ps_pypsa.models import create_component
from tz_ps_pypsa.statics import PyPSAMethods

FRAMEWORK_NAME = PyPSAMethods.FRAMEWORK_NAME

import_pypsa_network = PyPSAMethods.import_pypsa_network

Framework.register(FRAMEWORK_NAME, create_component)
